import { describe, expect, it } from "vitest";
import { INACTIVITY_LIMIT_MS, isIdle } from "./inactivity";

describe("isIdle — cierre por inactividad", () => {
  const ahora = 1_000_000_000_000;

  it("no está inactivo antes del límite", () => {
    expect(isIdle(ahora - (INACTIVITY_LIMIT_MS - 1), ahora)).toBe(false);
  });

  it("está inactivo al llegar al límite", () => {
    expect(isIdle(ahora - INACTIVITY_LIMIT_MS, ahora)).toBe(true);
    expect(isIdle(ahora - 3 * INACTIVITY_LIMIT_MS, ahora)).toBe(true);
  });

  it("sin marca no se cierra: es un navegador sin storage, no una sesión abandonada", () => {
    expect(isIdle(null, ahora)).toBe(false);
  });

  it("el límite por defecto es de 30 minutos", () => {
    expect(INACTIVITY_LIMIT_MS).toBe(30 * 60_000);
  });
});
