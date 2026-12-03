import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bloqueo de lote (fase 1).
 *
 * El estado BLOQUEADO ya existía en `lots.status`, pero ninguna salida lo
 * respetaba y no había forma de saber quién lo puso ni por qué. Esta migración:
 *
 *   1. Agrega el motivo, la nota, la fecha y quién bloqueó. Son columnas
 *      opcionales: ningún lote existente cambia.
 *   2. Da el permiso `lots.approve` ("Bloquear / liberar") a ADMIN y MANAGER.
 *      Es obligatorio antes del código nuevo: `PermissionGuard` falla cerrado,
 *      y sin estas filas nadie —ni el ADMIN— podría bloquear.
 *
 * Los lotes que YA estén en BLOQUEADO al desplegar quedan sin motivo
 * registrado y empiezan a frenar salidas. Revisarlos antes:
 *   SELECT "lotCode", "stockActual" FROM lots WHERE status = 'BLOQUEADO';
 */
export class AddLotBlock1785600000000 implements MigrationInterface {
  name = 'AddLotBlock1785600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "lots" ADD COLUMN IF NOT EXISTS "blockedReason" character varying(30)`);
    await queryRunner.query(`ALTER TABLE "lots" ADD COLUMN IF NOT EXISTS "blockedNote" text`);
    await queryRunner.query(`ALTER TABLE "lots" ADD COLUMN IF NOT EXISTS "blockedAt" TIMESTAMP`);
    await queryRunner.query(`ALTER TABLE "lots" ADD COLUMN IF NOT EXISTS "blockedById" uuid`);

    for (const role of ['ADMIN', 'MANAGER']) {
      await queryRunner.query(
        `INSERT INTO "role_permissions" ("role", "module", "action", "allowed")
         VALUES ($1, 'lots', 'approve', true)
         ON CONFLICT DO NOTHING`,
        [role],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "role_permissions" WHERE "module" = 'lots' AND "action" = 'approve'`);
    await queryRunner.query(`ALTER TABLE "lots" DROP COLUMN IF EXISTS "blockedById"`);
    await queryRunner.query(`ALTER TABLE "lots" DROP COLUMN IF EXISTS "blockedAt"`);
    await queryRunner.query(`ALTER TABLE "lots" DROP COLUMN IF EXISTS "blockedNote"`);
    await queryRunner.query(`ALTER TABLE "lots" DROP COLUMN IF EXISTS "blockedReason"`);
  }
}
