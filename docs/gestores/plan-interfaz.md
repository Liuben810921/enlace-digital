# Plan de interfaz de gestores de ENLACE DIGITAL

Lista de trabajo para revisar y avanzar fase por fase. Las decisiones finales corresponden al usuario; cada fase incluye revisión técnica y recomendación CTO.

## 1. Acceso individual
- Cada gestor usa su propia cuenta.
- Administración crea, habilita, pausa y desactiva accesos.
- Punto en curso: incorporar tres botones uniformes en el encabezado: Administración, Cliente y Gestor, conservando el carrito por separado.

## 2. Permisos por rol y aislamiento
- El gestor consulta únicamente sus clientes, ventas, pedidos y comisiones.
- Las operaciones se validan en backend y con políticas de Supabase; la interfaz no es la frontera de seguridad.

## 3. Navegación sencilla
- Inicio, Nueva venta, Mis ventas, Clientes y Comisiones.
- En móvil, controles grandes y acceso directo entre secciones.

## 4. Inicio con métricas reales
- Ventas del día y del mes, pedidos pendientes, entregas en curso y comisiones por estado.
- Mostrar solo datos persistidos y estados claramente definidos.

## 5. Flujo de nueva venta
- Buscar productos disponibles, seleccionar cliente, confirmar destinatario/dirección, revisar pago y mensajería y confirmar.
- Guardar borradores y evitar pedidos duplicados por reintentos.

## 6. Precio y comisión
- Regla de referencia: comisión fija por producto más el 100 % del importe adicional sobre el precio oficial.
- Definir descuentos, recargos, momento de reconocimiento y reversos antes de liquidar.

## 7. Estados de pedido
- Borrador, pendiente de confirmación, confirmado, en preparación, en mensajería, entregado y cancelado.
- Cada transición valida permisos y registra actor y fecha.

## 8. Clientes y privacidad
- Limitar los datos visibles a los necesarios para la venta y entrega.
- Registrar cambios relevantes en teléfono, destinatario y dirección.

## 9. Comisiones y liquidaciones
- Libro de movimientos por línea y pedido: precio oficial, precio vendido, comisión fija, adicional y estado.
- El gestor no aprueba ni liquida su propia comisión.

## 10. Administración de gestores
- Crear y administrar cuentas, asignar roles, definir comisiones, consultar actividad y revisar liquidaciones.
- Conservar el historial de una cuenta desactivada.

## 11. Seguridad y auditoría
- Vincular pedidos al gestor en backend, validar cada escritura, guardar historial y limitar exposición de datos personales.

## 12. Responsive y conectividad
- Diseñar para móvil y PC.
- Informar qué se guardó y qué sigue pendiente ante conexiones inestables.
