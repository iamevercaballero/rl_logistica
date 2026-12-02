import { useEffect, useRef } from "react";

/**
 * Cierre de sesión por inactividad.
 *
 * Sin esto, una PC del depósito quedaba con la sesión de alguien abierta todo
 * el día: el token se renovaba solo mientras la pestaña estuviera abierta,
 * aunque nadie la tocara. Ahora, pasados `INACTIVITY_LIMIT_MS` sin teclado,
 * mouse ni toques, se cierra la sesión.
 *
 * La última actividad se guarda en localStorage para compartirla entre
 * pestañas: trabajar en una mantiene vivas las demás, y una pestaña olvidada no
 * cierra la sesión de quien está trabajando en otra. Es solo una marca de
 * tiempo, no un dato sensible.
 */
export const INACTIVITY_LIMIT_MS = 30 * 60_000;

const ACTIVITY_KEY = "rl:lastActivity";
const LOGOUT_REASON_KEY = "rl:logoutReason";

/** Cada cuánto se escribe la marca como máximo (mover el mouse dispara cientos de eventos). */
const WRITE_THROTTLE_MS = 10_000;
const CHECK_EVERY_MS = 30_000;

export function markActivity(now = Date.now()): void {
  try { localStorage.setItem(ACTIVITY_KEY, String(now)); } catch { /* sin storage: sólo se pierde compartir entre pestañas */ }
}

export function readLastActivity(): number | null {
  try {
    const raw = localStorage.getItem(ACTIVITY_KEY);
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/**
 * ¿Pasó el límite? Sin marca registrada no se considera inactivo: la marca se
 * escribe al iniciar sesión, así que su ausencia es un navegador sin storage,
 * no una sesión abandonada.
 */
export function isIdle(last: number | null, now: number, limit = INACTIVITY_LIMIT_MS): boolean {
  return last !== null && now - last >= limit;
}

/** Motivo del último cierre automático, para avisarlo en el login (se lee una sola vez). */
export function setLogoutReason(reason: "inactividad"): void {
  try { sessionStorage.setItem(LOGOUT_REASON_KEY, reason); } catch { /* el aviso es opcional */ }
}

export function takeLogoutReason(): string | null {
  try {
    const reason = sessionStorage.getItem(LOGOUT_REASON_KEY);
    sessionStorage.removeItem(LOGOUT_REASON_KEY);
    return reason;
  } catch {
    return null;
  }
}

const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"] as const;

/**
 * Vigila la actividad mientras hay sesión y llama a `onIdle` una sola vez al
 * pasar el límite. Revisa también al volver a la pestaña y al montar: una
 * pestaña que el navegador restauró horas después se cierra de entrada.
 */
export function useInactivityLogout(active: boolean, onIdle: () => void): void {
  const onIdleRef = useRef(onIdle);
  useEffect(() => { onIdleRef.current = onIdle; }, [onIdle]);

  useEffect(() => {
    if (!active) return;
    let fired = false;
    let lastWrite = 0;

    const check = () => {
      if (fired || !isIdle(readLastActivity(), Date.now())) return;
      fired = true;
      onIdleRef.current();
    };
    const onActivity = () => {
      if (fired) return;
      const now = Date.now();
      if (now - lastWrite < WRITE_THROTTLE_MS) return;
      // Si ya venció (p. ej. la PC estuvo suspendida), mover el mouse no la revive.
      if (isIdle(readLastActivity(), now)) { check(); return; }
      lastWrite = now;
      markActivity(now);
    };
    const onVisible = () => { if (document.visibilityState === "visible") check(); };

    check();
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    for (const ev of ACTIVITY_EVENTS) window.addEventListener(ev, onActivity, { passive: true });
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, onActivity);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [active]);
}
