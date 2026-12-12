import { Catch } from '../../utils/Catch'
import { OperationalError } from '../../utils/OperationalError'
import {
  ContentOwnerReportService,
  OwnerReportKind,
} from '../../services/core/ContentOwnerReportService'

export class ContentOwnerReportController {
  static publicLicenseeReport = Catch.async(async (req, res) => {
    const html = await ContentOwnerReportService.publicLicenseeHtml(req.params.token)
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.status(200).send(html)
  })

  static publicReport = Catch.async(async (req, res) => {
    const kind = req.params.kind as OwnerReportKind
    if (kind !== 'video' && kind !== 'live')
      throw new OperationalError('Invalid content report link', 404)
    const html = await ContentOwnerReportService.publicHtml(kind, req.params.token)
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.status(200).send(html)
  })
}
