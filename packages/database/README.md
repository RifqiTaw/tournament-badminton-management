# @tournament/database

PostgreSQL 17 persistence for the tournament system: Drizzle schema, reviewed migrations,
transaction helpers, repositories, and explicit domain-row mappers.

## Local workflow

```text
npm run db:up
npm run db:migrate
npm run db:seed
npm run db:test
```

The default development connection is `postgresql://tournament:tournament@localhost:5434/tournament`;
integration tests use the separate `tournament_test` database. Override them with `DATABASE_URL`
and `TEST_DATABASE_URL`. Copy `.env.example` when a local override is needed.

Database UUIDs and domain bracket structural keys are distinct. ORM row types stay inside this
package; contracts and domain entities never become Drizzle models.
