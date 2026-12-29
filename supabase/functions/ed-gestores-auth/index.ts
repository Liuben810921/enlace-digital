import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.10";

const url = Deno.env.get("SUPABASE_URL") || "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const allowedOrigins = new Set(["https://liuben810921.github.io"]);
const responseHeaders = (origin: string | null) => ({
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "Pragma": "no-cache",
  "Access-Control-Allow-Origin": allowedOrigins.has(origin || "") ? origin! : "https://liuben810921.github.io",
  "Access-Control-Allow-Headers": "content-type,apikey,authorization",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Vary": "Origin"
});
const reply = (req: Request, status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: responseHeaders(req.headers.get("origin")) });

async function sha(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes)).map(x => x.toString(16).padStart(2, "0")).join("");
}
function normalizePhone(raw: unknown) {
  const v = String(raw || "").trim();
  if (!/^\+?[\d\s().-]+$/.test(v)) return null;
  const digits = v.replace(/\D/g, "");
  if (!v.startsWith("+") && digits.length === 8) return "+53" + digits;
  if (!v.startsWith("+") && digits.length === 10 && digits.startsWith("53")) return "+" + digits;
  if (!v.startsWith("+") || !/^[1-9]\d{7,14}$/.test(digits)) return null;
  return "+" + digits;
}
async function readAdmin(req: Request) {
  const auth = req.headers.get("authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) return null;
  const { data: allowed, error: permissionError } = await db.rpc("ed_gestor_es_admin_privado", { p_admin_id: data.user.id });
  if (permissionError) {
    console.error("Manager administrator authorization failed", permissionError.code);
    throw new Error("No se pudo comprobar la autorización administrativa.");
  }
  if (allowed !== true) return null;
  return data.user;
}
async function rateLimit(key: string, max: number, seconds: number) {
  const { data, error } = await db.rpc("ed_cliente_limite_privado", {
    p_clave: key, p_max: max, p_ventana_seg: seconds
  });
  return !error && data === true;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: responseHeaders(req.headers.get("origin")) });
  if (req.method !== "POST") return reply(req, 405, { error: "Método no permitido." });
  const length = Number(req.headers.get("content-length") || "0");
  if (length > 4096) return reply(req, 413, { error: "Solicitud demasiado grande." });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply(req, 400, { error: "Solicitud no válida." }); }
  const action = String(body.action || "");

  if (action === "login" || action === "activate") {
    const phone = normalizePhone(body.phone);
    const password = String(body.password || "");
    const ip = (req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for")?.split(",")[0] || "unknown").trim().slice(0, 80);
    if (!phone || password.length < 10 || password.length > 128) return reply(req, 400, { error: "Revisa el teléfono y la contraseña (mínimo 10 caracteres)." });
    if (!(await rateLimit("gestor-ip:" + await sha(ip), 20, 900)) ||
        !(await rateLimit("gestor-phone:" + await sha(phone), 10, 900))) {
      return reply(req, 429, { error: "Demasiados intentos. Espera unos minutos e inténtalo de nuevo." });
    }
    const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
    const token = Array.from(tokenBytes).map(x => x.toString(16).padStart(2, "0")).join("");
    if (action === "login") {
      const { data, error } = await db.rpc("ed_gestor_login_privado", {
        p_usuario: phone, p_password: password, p_token_hash: await sha(token)
      });
      if (error) {
        console.error("Manager login failed", error.code);
        return reply(req, 500, { error: "No se pudo iniciar la sesión." });
      }
      if (!data) return reply(req, 401, { error: "Teléfono o contraseña incorrectos, o acceso temporalmente bloqueado." });
      return reply(req, 200, { gestor: data, token, expires_in: 2592000 });
    }
    const name = String(body.nombre || "").trim();
    const activationCode = String(body.activation_code || "").trim().toLowerCase();
    if (name.length < 2 || name.length > 150 || !/^[0-9a-f]{32}$/.test(activationCode)) {
      return reply(req, 400, { error: "Revisa el nombre y el código de activación." });
    }
    if (!(await rateLimit("gestor-activation-code:" + await sha(activationCode), 5, 1800))) {
      return reply(req, 429, { error: "Demasiados intentos para este código. Inténtalo más tarde." });
    }
    const { data, error } = await db.rpc("ed_gestor_activar_privado", {
      p_nombre: name, p_telefono: phone, p_codigo_hash: await sha(activationCode),
      p_password: password, p_token_hash: await sha(token)
    });
    if (error) {
      console.error("Manager activation failed", error.code);
      return reply(req, 500, { error: "No se pudo activar la cuenta." });
    }
    if (!data) return reply(req, 401, { error: "Datos o código de activación no válidos, vencidos o ya utilizados." });
    return reply(req, 201, { gestor: data, token, expires_in: 2592000 });
  }


  if (action === "dashboard") {
    const token = String(body.token || "");
    if (!/^[0-9a-f]{64}$/.test(token)) return reply(req, 401, { error: "Sesión no válida." });
    const { data: gestor, error: sessionError } = await db.rpc("ed_gestor_sesion_privada", { p_token_hash: await sha(token), p_revocar: false });
    if (sessionError) return reply(req, 503, { error: "No se pudo verificar la sesión." });
    if (!gestor) return reply(req, 401, { error: "La sesión caducó o está suspendida." });
    const offset = Number(body.offset || 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) return reply(req, 400, { error: "Página inválida." });
    const [metrics, orders] = await Promise.all([
      db.rpc("ed_gestor_metricas_servicio"),
      db.from("pedidos_prueba_centrales").select("id,codigo,estado,creado_en,venta_confirmada_en,total_usd,articulos,entrega_municipio,entrega_barrio,entrega_direccion", { count: "exact" })
        .eq("gestor_numero", gestor.numero).order("creado_en", { ascending: false }).range(offset, offset + 49)
    ]);
    if (metrics.error || orders.error) return reply(req, 503, { error: "No se pudieron cargar las estadísticas o pedidos." });
    const mine = (metrics.data || []).find((g: { numero: number }) => Number(g.numero) === Number(gestor.numero));
    return reply(req, 200, { gestor: mine || gestor, pedidos: orders.data || [], total_pedidos: orders.count || 0, offset });
  }
  if (action === "admin-order-sale") {
    let admin;
    try { admin = await readAdmin(req); } catch { return reply(req, 503, { error: "No se pudo verificar la autorización." }); }
    if (!admin) return reply(req, 403, { error: "Se requiere autorización administrativa." });
    const id = String(body.id || "");
    const manager = body.gestor_numero === null ? null : Number(body.gestor_numero);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
        (manager !== null && (!Number.isSafeInteger(manager) || manager < 1)) || typeof body.vendida !== "boolean")
      return reply(req, 400, { error: "Datos de asignación inválidos." });
    const { error } = await db.rpc("ed_gestor_pedido_accion_servicio", {
      p_id: id, p_gestor: manager, p_vendida: body.vendida, p_admin: admin.id
    });
    if (error) return reply(req, 400, { error: "No se pudo guardar. Comprueba el gestor, el estado del pedido y los permisos." });
    return reply(req, 200, { saved: true });
  }

  const token = String(body.token || "");
  if (action === "profile" || action === "logout" || action === "change-password") {
    if (!/^[0-9a-f]{64}$/.test(token)) return reply(req, 401, { error: "Sesión no válida." });
    const tokenHash = await sha(token);
    if (action === "profile" || action === "logout") {
      const { data, error } = await db.rpc("ed_gestor_sesion_privada", {
        p_token_hash: tokenHash, p_revocar: action === "logout"
      });
      if (error) return reply(req, 500, { error: "No se pudo verificar la sesión." });
      if (!data) return reply(req, 401, { error: "La sesión caducó o el acceso está suspendido." });
      return reply(req, 200, action === "logout" ? { closed: true } : { gestor: data });
    }
    const password = String(body.password || "");
    if (password.length < 10 || password.length > 128) return reply(req, 400, { error: "La contraseña nueva debe tener al menos 10 caracteres." });
    const { data, error } = await db.rpc("ed_gestor_cambiar_clave_privado", {
      p_token_hash: tokenHash, p_password: password
    });
    if (error) return reply(req, 500, { error: "No se pudo actualizar la contraseña." });
    if (data !== true) return reply(req, 401, { error: "La sesión caducó o el acceso está suspendido." });
    return reply(req, 200, { changed: true });
  }

  if (action === "admin-list" || action === "admin-create") {
    let admin;
    try { admin = await readAdmin(req); }
    catch { return reply(req, 503, { error: "No se pudo comprobar la autorización administrativa. Inténtalo nuevamente." }); }
    if (!admin) return reply(req, 403, { error: "Se requiere una cuenta administrativa autorizada." });
    if (action === "admin-list") {
      const { data, error } = await db.rpc("ed_gestor_metricas_servicio");
      if (error) return reply(req, 500, { error: "No se pudieron cargar los gestores." });
      return reply(req, 200, { gestores: data || [] });
    }
    const nombre = String(body.nombre || "").trim();
    const telefono = normalizePhone(body.telefono);
    if (nombre.length < 2 || nombre.length > 150 || !telefono) {
      return reply(req, 400, { error: "Revisa el nombre y el teléfono del gestor." });
    }
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const activationCode = Array.from(bytes).map(x => x.toString(16).padStart(2, "0")).join("");
    const { data, error } = await db.rpc("ed_gestor_crear_privado", {
      p_admin_id: admin.id, p_nombre: nombre, p_telefono: telefono,
      p_codigo_hash: await sha(activationCode)
    });
    if (error) {
      if (error.code === "23505") return reply(req, 409, { error: "Ya existe un gestor registrado con ese teléfono." });
      console.error("Manager create failed", error.code);
      return reply(req, 400, { error: "No se pudo aprobar el gestor. Comprueba los datos y el acceso administrativo." });
    }
    return reply(req, 201, { gestor: data, activation_code: activationCode });
  }
  return reply(req, 400, { error: "Operación no disponible." });
});
