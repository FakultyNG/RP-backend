import { Server } from 'socket.io'
import mongoose from 'mongoose'
import { createServer } from 'node:http'

import env from './env'
import { reeplayApp } from './app'
import { Assets } from './utils/Assets'
import { FileHandler } from './utils/FileHandler'
import { connectMongoDB } from './utils/connectDB'
import { socketChat } from './socket/socketEvents'
import { purgeOldTempMediaFiles } from './utils/purgeOldTempMediaFiles'
import { WithWorkerThread } from './utils/WithWorkerThread'
import { dropLegacyCustomerPhoneIndex } from './migrations/dropLegacyCustomerPhoneIndex'
import { reconcileViewAnalytics } from './migrations/reconcileViewAnalytics'
import { repairNegativeWalletBalances } from './migrations/repairNegativeWalletBalances'
import { migrateRailwayHls } from './migrations/migrateRailwayHls'
import { repairCategoryPositionIndex } from './migrations/repairCategoryPositionIndex'
import { ensureCanonicalGenres } from './migrations/ensureCanonicalGenres'
import { normalizeCustomerPreferences } from './migrations/normalizeCustomerPreferences'
import { reconcileStorePurchasePrices } from './migrations/reconcileStorePurchasePrices'
import { classifyStorePurchaseLedger } from './migrations/classifyStorePurchaseLedger'
import { auditMediaIntegrity } from './migrations/auditMediaIntegrity'
import { seedGooglePlayMovieTestStatement } from './migrations/seedGooglePlayMovieTestStatement'

const { PORT } = env

const app = reeplayApp()
const httpServer = createServer(app)
const io = new Server(httpServer, {
  cors: { origin: '*' },
})

const makeMediaDirectories = () => {
  Object.values(Assets.rootMediaDirs).forEach(dir => FileHandler.createDirIfNotExistSync(dir))
}

makeMediaDirectories()

connectMongoDB().then(async conn => {
  console.log(conn)
  httpServer.listen(PORT, async () => {
    console.log(`Node Server Listening on port: ${PORT} >>>>>> [http://localhost:${PORT}]`)

    socketChat(io)
    console.log('Sockets initited successfully')
    if (env.ENABLE_CRON) {
      await WithWorkerThread.manageJobs('START')
    } else {
      console.log('Cron jobs disabled for this service')
    }
    setInterval(() => purgeOldTempMediaFiles(), 600000) // every ten minutes
  })

  // Maintenance must not hold the HTTP health endpoint offline. Railway can
  // replace the previous healthy deployment as soon as the API is listening,
  // while idempotent repairs continue safely in the background.
  void (async () => {
    const runMaintenance = async (name: string, task: () => Promise<unknown>) => {
      try {
        return await task()
      } catch (error) {
        console.error(`Startup maintenance failed (${name}); API remains available`, error)
        return undefined
      }
    }

    await runMaintenance('legacy customer phone index', dropLegacyCustomerPhoneIndex)
    await runMaintenance('category placement position index', repairCategoryPositionIndex)
    await runMaintenance('canonical genre catalogue', ensureCanonicalGenres)
    await runMaintenance('customer preference defaults', normalizeCustomerPreferences)
    await runMaintenance('store purchase regional pricing', async () => {
      const summary = await reconcileStorePurchasePrices()
      console.log('Store purchase regional pricing complete', JSON.stringify(summary))
    })
    await runMaintenance('Google Play movie test statement', async () => {
      const summary = await seedGooglePlayMovieTestStatement()
      console.log('Google Play movie test statement complete', JSON.stringify(summary))
    })
    await runMaintenance('store purchase ledger classification', async () => {
      const summary = await classifyStorePurchaseLedger()
      console.log('Store purchase ledger classification complete', JSON.stringify(summary))
    })
    await runMaintenance('negative wallet balances', repairNegativeWalletBalances)
    await runMaintenance('view analytics', () => reconcileViewAnalytics({ ensureIndexes: true }))

    if (process.env.RUN_RAILWAY_HLS_MIGRATION === 'true') {
      const summary = await runMaintenance('Railway HLS migration', () => migrateRailwayHls())
      if (summary) {
        console.log('Railway HLS migration complete', JSON.stringify(summary))
      }
    }

    if (process.env.RUN_MEDIA_INTEGRITY_AUDIT === 'true') {
      await runMaintenance('media integrity audit', auditMediaIntegrity)
    }
  })()
})

httpServer.on('close', async () => {
  console.error('reeplay server is closed: ..... 😢😢......')
  process.exit()
})

// do not handle SIGKILL and SIGSTOP
process
  .on('uncaughtException', shutdown('uncaughtException'))
  .on('unhandledRejection', shutdown('unhandledRejection'))

function shutdown(exception: string) {
  return async (...args: any[]) => {
    setTimeout(() => process.exit(1), 400).unref()
    console.error('Server shutdown routine initiated for exception >>>> 🛑', exception)

    args.forEach(arg => console.error(arg.message ?? arg))

    console.error('Reasons >>>> 🛑:', args.join(' | '))

    // *********** clean up
    io.close()
    console.log('IO Websocket closed')

    if (env.ENABLE_CRON) {
      await WithWorkerThread.manageJobs('STOP')
    }
    await mongoose.connection.close(true)
    console.log('Mongoose connection closed')
    httpServer.close()
  }
}
