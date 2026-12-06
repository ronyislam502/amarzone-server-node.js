import cron from "node-cron";
import { AccountHealthServices } from "../modules/health/health.service";

export const initializeVendorHealthCron = () => {
    // Initial startup sweep (after 8s delay to ensure DB, models, and socket connections are fully ready)
    setTimeout(async () => {
        try {
            await AccountHealthServices.recalculateAllVendorsHealth();
        } catch (error) {
            console.error(
                "[Vendor Health Cron] Error during startup vendor health recalculation:",
                error
            );
        }
    }, 8000);

    // Scheduled recurring job: Every hour on the hour ("0 * * * *")
    cron.schedule("0 * * * *", async () => {
        try {
            await AccountHealthServices.recalculateAllVendorsHealth();
        } catch (error) {
            console.error(
                "[Vendor Health Cron] Error during hourly vendor health recalculation:",
                error
            );
        }
    });
};
