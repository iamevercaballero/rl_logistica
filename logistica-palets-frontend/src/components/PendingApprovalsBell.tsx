import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { getPendingApprovalCount } from "../api/adjustments";
import { useAuth } from "../auth/AuthContext";
import { can } from "../auth/permissions";
import { useActiveWarehouseId } from "../contexts/WarehouseContext";
import { useWarehouseEvent } from "../contexts/SocketContext";

/** Estado de navegación que abre Diferencia de inventario → Solicitudes pendientes. */
export const ABRIR_AJUSTES_PENDIENTES = "ajustes-pendientes";

/**
 * Campana del encabezado: cuántas solicitudes de ajuste esperan la aprobación
 * de quien está mirando. Solo la ven los usuarios que pueden aprobar.
 *
 * A propósito no es cargosa: sin sonido, sin ventanas emergentes ni toasts. Es
 * un número que aparece cuando hay algo que atender y desaparece cuando no.
 * El conteo lo hace el backend, que descuenta las que el usuario creó y no
 * puede aprobar por segregación de funciones.
 *
 * Se actualiza al instante con el evento `adjustments:changed` y, por si la
 * conexión en vivo se cae, cada minuto y al volver a la pestaña.
 */
export default function PendingApprovalsBell() {
  const { user } = useAuth();
  const puedeAprobar = can(user, "adjustments", "approve");
  const activeWarehouseId = useActiveWarehouseId();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const countQ = useQuery({
    queryKey: ["adjustments", "pending-for-me", activeWarehouseId],
    queryFn: () => getPendingApprovalCount(activeWarehouseId),
    enabled: puedeAprobar && !!activeWarehouseId,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  useWarehouseEvent("adjustments:changed", () => {
    void queryClient.invalidateQueries({ queryKey: ["adjustments"] });
  });

  if (!puedeAprobar) return null;

  const count = countQ.data?.count ?? 0;
  const titulo = count > 0
    ? `${count} solicitud${count !== 1 ? "es" : ""} de ajuste esperando tu aprobación`
    : "No hay solicitudes esperando tu aprobación";

  return (
    <button
      type="button"
      className="btn"
      title={titulo}
      aria-label={titulo}
      onClick={() => navigate("/movements", { state: { abrir: ABRIR_AJUSTES_PENDIENTES } })}
      style={{
        position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center",
        padding: "5px 9px", color: count > 0 ? "var(--warning)" : "var(--muted)",
      }}
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.73 21a2 2 0 0 1-3.46 0" />
      </svg>
      {count > 0 && (
        <span
          aria-hidden="true"
          style={{
            position: "absolute", top: -6, right: -6, minWidth: 18, height: 18, padding: "0 5px",
            borderRadius: 9, background: "var(--warning)", color: "#000",
            fontSize: 11, fontWeight: 800, lineHeight: "18px", textAlign: "center",
          }}
        >
          {count > 99 ? "99+" : count}
        </span>
      )}
    </button>
  );
}
