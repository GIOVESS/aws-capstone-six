/** Single source of truth for names and tunables. Tests import these instead of hard-coding. */
export const CONFIG = {
  project: 'cap6',
  stackName: 'Cap6Observability',
  region: 'us-east-1',
  azCount: 2,

  appPort: 8080,
  healthPath: '/health',
  webHealthPath: '/health',

  // Database Insights (the successor of Performance Insights) is not supported on db.t3.micro/small
  // or db.t4g.micro/small, so the smallest class that supports it is used.
  db: { identifier: 'cap6-db', name: 'shop', adminUser: 'shopadmin', port: 3306, slowQuerySeconds: 1, monitoringSeconds: 60 },

  web: { count: 2 },
  app: { cpu: 512, memory: 1024, count: 2, dbReadTimeoutSeconds: 2 },
  xrayDaemonImage: 'public.ecr.aws/xray/aws-xray-daemon:3.7.2',

  logGroups: {
    httpdAccess: '/cap6/web/httpd-access',
    httpdError: '/cap6/web/httpd-error',
    app: '/cap6/app',
    rdsSlow: '/aws/rds/instance/cap6-db/slowquery',
    rdsError: '/aws/rds/instance/cap6-db/error',
  },

  metrics: { namespace: 'Cap6/App', errorCount: 'ErrorCount' },

  alarms: {
    ecsCpu: { name: 'cap6-ecs-cpu-high', threshold: 80 },
    alb5xx: { name: 'cap6-alb-5xx-rate', thresholdPercent: 5, minRequests: 10 },
    errorCount: { name: 'cap6-app-error-count', threshold: 10, periodMinutes: 5 },
  },
  dashboardName: 'Cap6-Observability',
  firehose: { name: 'cap6-logs-to-s3', bufferSeconds: 60 },
  investigateTag: { key: 'investigate', value: 'true' },
} as const;
