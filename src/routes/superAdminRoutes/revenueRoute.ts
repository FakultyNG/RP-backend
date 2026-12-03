import { Router } from 'express'
import { AdminRevenueController } from '../../controllers/admins/revenue.admin'

export const superAdminRevenueRouter = Router()

superAdminRevenueRouter.get('/overview', AdminRevenueController.overview)
superAdminRevenueRouter.get('/export.csv', AdminRevenueController.exportCsv)
superAdminRevenueRouter.get('/settings', AdminRevenueController.getSettings)
superAdminRevenueRouter.put('/settings', AdminRevenueController.updateSettings)
superAdminRevenueRouter.get('/content/:videoId', AdminRevenueController.contentDetail)
