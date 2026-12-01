import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { z } from "@medusajs/framework/zod";

// Longest chart range accepted; the chart has one point per day.
const MAX_RANGE_DAYS = 3 * 366;
const DAY_MS = 24 * 60 * 60 * 1000;

const isValidDate = (value: string) => !Number.isNaN(Date.parse(value));

const CustomerAnalyticsQuerySchema = z
  .object({
    start_date: z.string().refine(isValidDate, { message: "start_date must be a valid date" }),
    end_date: z.string().refine(isValidDate, { message: "end_date must be a valid date" }),
    customer_id: z.string().min(1)
  })
  // Range checks pass when a date is invalid; the field check above reports that.
  .refine((q) => !(Date.parse(q.end_date) < Date.parse(q.start_date)), {
    message: "end_date must be on or after start_date"
  })
  .refine((q) => !(Date.parse(q.end_date) - Date.parse(q.start_date) > MAX_RANGE_DAYS * DAY_MS), {
    message: `Date range cannot exceed ${MAX_RANGE_DAYS} days`
  });

export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  try {
    // Validate query parameters
    const result = CustomerAnalyticsQuerySchema.safeParse(req.query);
    if (!result.success) {
      const message = result.error.issues.map((issue) => issue.message).join("; ");
      return res.status(400).json({ message: message || "Start date, end date, and customer ID are required" });
    }

    const { start_date, end_date, customer_id } = result.data;

    // Get the query service from the request scope
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);

    // Get this customer's placed orders with line items. Canceled orders are
    // excluded, and so are draft orders (quote requests create one), which
    // are not spend until the quote is accepted.
    const { data: validOrders } = await query.graph({
      entity: "order",
      fields: [
        "created_at",
        "total",
        "status",
        "customer_id",
        "items.*",
        "items.product_id",
        "items.product_title",
        "items.quantity",
        "items.unit_price"
      ],
      filters: {
        customer_id,
        is_draft_order: false,
        status: { $nin: ["canceled", "draft"] }
      }
    });

    const now = new Date();

    // Helper to calculate period totals
    const calculatePeriodTotal = (startDate: Date, endDate: Date) => {
      return validOrders.reduce((total: number, order: any) => {
        const orderDate = new Date(order.created_at);
        if (orderDate >= startDate && orderDate <= endDate) {
          return total + Number(order.total);
        }
        return total;
      }, 0);
    };

    // Periods for tiles (fixed time periods regardless of chart time frame)
    const periods = {
      oneWeek: {
        current: { 
          start: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000), 
          end: now 
        },
        previous: { 
          start: new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000), 
          end: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) 
        }
      },
      oneMonth: {
        current: { 
          start: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000), 
          end: now 
        },
        previous: { 
          start: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000), 
          end: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) 
        }
      },
      threeMonths: {
        current: { 
          start: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000), 
          end: now 
        },
        previous: { 
          start: new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000), 
          end: new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000) 
        }
      },
      sixMonths: {
        current: { 
          start: new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000), 
          end: now 
        },
        previous: { 
          start: new Date(now.getTime() - 360 * 24 * 60 * 60 * 1000), 
          end: new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000) 
        }
      },
      oneYear: {
        current: { 
          start: new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000), 
          end: now 
        },
        previous: { 
          start: new Date(now.getTime() - 730 * 24 * 60 * 60 * 1000), 
          end: new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000) 
        }
      }
    };

    // Calculate tile data (using fixed time periods)
    const tileData = {
      oneWeek: {
        current: calculatePeriodTotal(periods.oneWeek.current.start, periods.oneWeek.current.end),
        previous: calculatePeriodTotal(periods.oneWeek.previous.start, periods.oneWeek.previous.end)
      },
      oneMonth: {
        current: calculatePeriodTotal(periods.oneMonth.current.start, periods.oneMonth.current.end),
        previous: calculatePeriodTotal(periods.oneMonth.previous.start, periods.oneMonth.previous.end)
      },
      threeMonths: {
        current: calculatePeriodTotal(periods.threeMonths.current.start, periods.threeMonths.current.end),
        previous: calculatePeriodTotal(periods.threeMonths.previous.start, periods.threeMonths.previous.end)
      },
      sixMonths: {
        current: calculatePeriodTotal(periods.sixMonths.current.start, periods.sixMonths.current.end),
        previous: calculatePeriodTotal(periods.sixMonths.previous.start, periods.sixMonths.previous.end)
      },
      oneYear: {
        current: calculatePeriodTotal(periods.oneYear.current.start, periods.oneYear.current.end),
        previous: calculatePeriodTotal(periods.oneYear.previous.start, periods.oneYear.previous.end)
      }
    };

    // Calculate percentage changes
    const calculatePercentageChange = (current: number, previous: number) => {
      if (previous === 0) return current > 0 ? 100 : 0;
      return ((current - previous) / previous) * 100;
    };

    const percentageChanges = {
      oneWeek: calculatePercentageChange(tileData.oneWeek.current, tileData.oneWeek.previous),
      oneMonth: calculatePercentageChange(tileData.oneMonth.current, tileData.oneMonth.previous),
      threeMonths: calculatePercentageChange(tileData.threeMonths.current, tileData.threeMonths.previous),
      sixMonths: calculatePercentageChange(tileData.sixMonths.current, tileData.sixMonths.previous),
      oneYear: calculatePercentageChange(tileData.oneYear.current, tileData.oneYear.previous)
    };

    // Filter orders for chart based on selected time frame
    const chartStartDate = new Date(String(start_date));
    const chartEndDate = new Date(String(end_date));
    const chartOrders = validOrders.filter((order: any) => {
      const orderDate = new Date(order.created_at);
      return orderDate >= chartStartDate && orderDate <= chartEndDate;
    });

    // Generate complete date range for consistent intervals
    const generateDateRange = (start: Date, end: Date) => {
      const dates: Date[] = [];
      const current = new Date(start);
      current.setHours(0, 0, 0, 0); // Start at beginning of day
      
      while (current <= end) {
        dates.push(new Date(current));
        current.setDate(current.getDate() + 1);
      }
      return dates;
    };

    const dateRange = generateDateRange(chartStartDate, chartEndDate);
    
    // Create a map of orders by date for quick lookup
    const ordersByDate = new Map();
    chartOrders.forEach((order: any) => {
      const orderDate = new Date(order.created_at);
      const dateKey = orderDate.toISOString().split('T')[0]; // YYYY-MM-DD format
      if (!ordersByDate.has(dateKey)) {
        ordersByDate.set(dateKey, []);
      }
      ordersByDate.get(dateKey).push(order);
    });

    // Format data for chart with complete date range
    const labels = dateRange.map(date => {
      return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
      });
    });

    const orderData = dateRange.map(date => {
      const dateKey = date.toISOString().split('T')[0];
      const dayOrders = ordersByDate.get(dateKey) || [];
      return dayOrders.reduce((total: number, order: any) => total + Number(order.total), 0);
    });

    // Calculate product purchase statistics
    const productStats = new Map();

    // Process all valid orders to get product statistics
    validOrders.forEach((order: any) => {
      if (order.items && Array.isArray(order.items)) {
        order.items.forEach((item: any) => {
          const productId = item.product_id;
          const productTitle = item.product_title || 'Unknown Product';
          const quantity = Number(item.quantity) || 0;
          const unitPrice = Number(item.unit_price) || 0;

          if (!productStats.has(productId)) {
            productStats.set(productId, {
              id: productId,
              title: productTitle,
              totalQuantity: 0,
              totalRevenue: 0,
              orderCount: 0
            });
          }

          const stats = productStats.get(productId);
          stats.totalQuantity += quantity;
          stats.totalRevenue += quantity * unitPrice;
          stats.orderCount += 1;
        });
      }
    });

    // Convert to array and sort by quantity
    const productArray = Array.from(productStats.values());

    // Sort by total quantity for most/least bought
    const sortedByQuantity = [...productArray].sort((a, b) => b.totalQuantity - a.totalQuantity);

    // Get top 10 most bought and bottom 10 least bought
    const topProducts = sortedByQuantity.slice(0, 10);
    const leastProducts = sortedByQuantity.filter(p => p.totalQuantity > 0).slice(-10).reverse();

    return res.json({
      labels,
      payments: orderData,
      tileData: {
        oneWeek: {
          current: tileData.oneWeek.current,
          previous: tileData.oneWeek.previous,
          percentageChange: percentageChanges.oneWeek
        },
        oneMonth: {
          current: tileData.oneMonth.current,
          previous: tileData.oneMonth.previous,
          percentageChange: percentageChanges.oneMonth
        },
        threeMonths: {
          current: tileData.threeMonths.current,
          previous: tileData.threeMonths.previous,
          percentageChange: percentageChanges.threeMonths
        },
        sixMonths: {
          current: tileData.sixMonths.current,
          previous: tileData.sixMonths.previous,
          percentageChange: percentageChanges.sixMonths
        },
        oneYear: {
          current: tileData.oneYear.current,
          previous: tileData.oneYear.previous,
          percentageChange: percentageChanges.oneYear
        }
      },
      topProducts,
      leastProducts
    });
  } catch (error) {
    console.error("Error in customer analytics API:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
}; 