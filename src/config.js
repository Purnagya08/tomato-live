const need = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var ${name}`);
  return value;
};

export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: need('DATABASE_URL'),
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  jwtSecret: need('JWT_SECRET'),
  webhookSecret: need('WEBHOOK_SECRET'),
  evalHooks: process.env.EVAL_HOOKS === 'true',
};
