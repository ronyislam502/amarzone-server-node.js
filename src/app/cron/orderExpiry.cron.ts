import cron from "node-cron";
import { OrderServices } from "../modules/order/order.service";

export const initializeOrderExpiryCron = () => {
    // Initial startup sweep (5s delay to ensure DB and socket connections are fully ready)
    setTimeout(async () => {
        try {
            await OrderServices.cancelExpiredUnpaidOrders(7);
        } catch (error) {
            console.error(
                "[Order Expiry Cron] Error during startup order expiry sweep:",
                error
            );
        }
    }, 5000);

    // Scheduled recurring job: every hour on the hour
    cron.schedule("0 * * * *", async () => {
        try {
            await OrderServices.cancelExpiredUnpaidOrders(7);
        } catch (error) {
            console.error(
                "[Order Expiry Cron] Error during hourly order expiry sweep:",
                error
            );
        }
    });
};
