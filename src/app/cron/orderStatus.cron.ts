import cron from "node-cron";
import { OrderServices } from "../modules/order/order.service";

export const initializeOrderStatusCron = () => {
    // Initial startup sweep (5s delay to ensure DB and socket connections are fully ready)
    setTimeout(async () => {
        try {
            await OrderServices.scheduleOrderStatusUpdates();
        } catch (error) {
            console.error(
                "[Order Status Cron] Error during startup order status sweep:",
                error
            );
        }
    }, 5000);

    // Scheduled recurring job: every 15 minutes
    cron.schedule("*/15 * * * *", async () => {
        try {
            await OrderServices.scheduleOrderStatusUpdates();
        } catch (error) {
            console.error(
                "[Order Status Cron] Error during order status sweep:",
                error
            );
        }
    });
};
