import { Controller, Get, Inject, Module } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorService,
  TerminusModule,
} from '@nestjs/terminus';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { migrationDirectory } from '@senche/warehouse/postgres/migrate';
import { transaction } from '@senche/warehouse/postgres/database';
import { assertDatabaseWorkspace } from '@senche/warehouse/postgres/workspace';
import type { Runtime } from './runtime.js';
import { sharedReadiness } from './shared-admin.js';
import { Public } from './auth.guard.js';

async function requiredMigrations(shared = false) {
  const directory = migrationDirectory(shared);
  const names = (await readdir(directory)).filter((name) => /^\d+_[a-z_]+\.sql$/.test(name));
  if (!names.length) throw new Error('Missing migration bundle');
  return Promise.all(
    names.map(
      async (name) =>
        [
          (shared ? 'shared/' : '') + name,
          createHash('sha256')
            .update(await readFile(new URL(name, directory)))
            .digest('hex'),
        ] as const,
    ),
  );
}

@Public()
@Controller('health')
class HealthController {
  private readonly expected = requiredMigrations();
  constructor(
    @Inject('SENCHE_RUNTIME') private readonly runtime: Runtime,
    @Inject(HealthCheckService) private readonly checks: HealthCheckService,
    @Inject(HealthIndicatorService) private readonly indicators: HealthIndicatorService,
  ) {}
  @Get('live')
  live() {
    return { status: 'ok' };
  }
  @Get('ready')
  @HealthCheck()
  ready() {
    return this.checks.check([
      async () => {
        const state = this.indicators.check('postgres');
        try {
          const required = await this.expected;
          if (this.runtime.shared) {
            const ok = await sharedReadiness(
              this.runtime.workspace,
              this.runtime.shared.apiKey,
              [...required, ...(await requiredMigrations(true))],
              this.runtime.shared.request,
            );
            return ok ? state.up() : state.down();
          }
          return await transaction(this.runtime.pool, async (tx) => {
            await assertDatabaseWorkspace(tx, this.runtime.workspace);
            const applied = await tx.query<{ name: string; checksum: string }>(
              'SELECT name,checksum FROM schema_migration',
            );
            const checksums = new Map(applied.rows.map((row) => [row.name, row.checksum]));
            return required.every(([name, checksum]) => checksums.get(name) === checksum)
              ? state.up()
              : state.down();
          });
        } catch {
          return state.down();
        }
      },
    ]);
  }
}
@Module({ imports: [TerminusModule], controllers: [HealthController] })
export class HealthModule {}
