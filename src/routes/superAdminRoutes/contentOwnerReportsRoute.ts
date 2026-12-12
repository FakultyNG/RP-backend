import { Router } from 'express'
import { ContentOwnerReportsController } from '../../controllers/admins/contentOwnerReports.admin'

export const superAdminContentOwnerReportsRouter = Router()
superAdminContentOwnerReportsRouter.put(
  '/:kind/:id/settings',
  ContentOwnerReportsController.updateSettings,
)
superAdminContentOwnerReportsRouter.get('/:kind/:id', ContentOwnerReportsController.preview)
superAdminContentOwnerReportsRouter.get(
  '/:kind/:id/deliveries',
  ContentOwnerReportsController.deliveries,
)
superAdminContentOwnerReportsRouter.post(
  '/:kind/:id/send',
  ContentOwnerReportsController.sendReport,
)
superAdminContentOwnerReportsRouter.post(
  '/:kind/:id/regenerate-link',
  ContentOwnerReportsController.regenerateLink,
)
