export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    if (process.env.NEXT_PHASE === 'phase-production-build') {
      return
    }

    try {
      const { parseEnv } = await import('./env')
      parseEnv(process.env)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      process.stderr.write(`${message}\n`)
      process.exit(1)
    }

    const { shouldAutoRunJobs } = await import('./jobs/shouldAutoRun')
    if (shouldAutoRunJobs()) {
      const [{ getPayload }, { default: config }, { markJobsAutoRunActive }] = await Promise.all([
        import('payload'),
        import('@payload-config'),
        import('./hooks/revalidate'),
      ])
      // R-5 §2: jobs run by autoRun cannot refresh cached pages; their skipped revalidations are logged.
      markJobsAutoRunActive()
      const payload = await getPayload({ config, cron: true })
      payload.logger.warn(
        'jobs.autoRun is on: scheduled publish cannot refresh cached pages from this runner. Production runs jobs through GET /api/payload-jobs/run (R-5).',
      )
    }
  }
}
