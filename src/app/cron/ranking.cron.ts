import cron from "node-cron";
import { RankingServices } from "../modules/ranking/ranking.service";

export const initializeRankingCron = () => {
    // Initial startup sweep (after 10s delay to ensure DB, models, and socket connections are ready)
    setTimeout(async () => {
        try {
            await RankingServices.recalculateAllBSR();
        } catch (error) {
            console.error(
                "[Ranking Cron] Error during startup BSR calculation:",
                error
            );
        }
    }, 10000);

    // Scheduled recurring job: Every hour on the hour ("0 * * * *")
    cron.schedule("0 * * * *", async () => {
        try {
            await RankingServices.recalculateAllBSR();
        } catch (error) {
            console.error(
                "[Ranking Cron] Error during hourly BSR recalculation:",
                error
            );
        }
    });
};
