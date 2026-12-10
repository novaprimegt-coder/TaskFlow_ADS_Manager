# TaskFlow ADS V12 — Segmentación y cumplimiento de entrega

## Propósito
Publicidad accesible, segmentada y verificable dentro de TaskFlow. La funcionalidad se limita a herramientas con resultados observables; una solicitud de impresiones no se anuncia como venta de impresiones garantizadas.

## Tres criterios en una única campaña
1. **Edad:** declarada por un adulto que haya consentido perfilado; nunca inferida desde la solicitud del anunciante o un visitante anónimo.
2. **País y región:** área declarada voluntariamente con autorización independiente. No se infiere residencia por IP ni se ofrece segmentación por radio no implementada.
3. **Preferencias:** temas coincidentes con clics publicitarios confirmados de adultos que autorizaron el perfilado. Si no hay intereses aprendidos, solo son elegibles anuncios de audiencia general.

Los tres filtros se aplican juntos en el servicio privado **antes de emitir una selección**. La interfaz permite configurarlos en el mismo paso.

## Presupuesto económico
- Presupuesto ajustable desde Q1, inicial sugerido Q10 también al abrir una campaña nueva. Editar una campaña conserva su importe. No es precio fijo por impresión.
- Los cobros siguen las condiciones comerciales vigentes y el saldo PayPal acreditado; **no se configura automáticamente US$1 por 100 impresiones** porque eso requiere una tarifa y capacidad autorizadas.
- El presupuesto de la campaña no es una promesa por sí mismo.

## Entrega comprobada y protección del cliente
- El cliente espera que el creativo se cargue y esté al menos 50 % visible de forma continua durante 1 segundo.
- El servidor rechaza confirmaciones efectuadas antes de 1 segundo desde la selección, además de comprobar token, sesión, creatividad, fecha, duplicados, aprobación y cupo.
- El informe utiliza selecciones **confirmadas** y distingue las impresiones acumuladas después de la autorización del total de los últimos 30 días.
- La autorización de un cupo requiere historial real de 7 días, inventario verificable, plazo y límites de capacidad. Los filtros específicos de edad, región, municipio, barrio o intereses no pueden usar inventario general como prueba contractual; siguen disponibles para campañas segmentadas sin cupo garantizado. Los radios no operativos se retiran del formulario nuevo y los radios históricos solo se eliminan mediante una elección explícita al editar. Sin datos suficientes no se acepta una promesa contractual.
- Las campañas pagadas sin **ninguna** impresión confirmada en un día de cobro reciben un **crédito al saldo publicitario ADS**, una vez transcurridos el día facturado y uno adicional.
- Si una meta de impresiones **autorizada** finaliza con déficit, se acredita al saldo ADS la proporción incumplida del importe realmente cobrado, redondeada en beneficio del anunciante. Se descuentan créditos previamente otorgados para evitar dobles compensaciones.
- El movimiento queda auditado en el libro de pagos y en el registro privado de créditos. La conciliación es **idempotente**: reintentarla no duplica saldo. Un crédito ADS **no equivale a un reembolso automático a PayPal**.
- La conciliación se programa para ejecutarse una vez al día. El tablero y CSV muestran los créditos confirmados, sin cifras estimadas.

## Qué no se afirma
No se pueden prometer futuras impresiones sin suficiente demanda y usuarios elegibles. Tampoco se prometen ventas, conversiones, clics o instalaciones. El software no ofrece evidencia absoluta contra todas las formas posibles de fraude: las verificaciones reducen errores y abuso sin sustituir una auditoría independiente.

## Activación segura
1. Ejecutar pruebas aisladas de privacidad, cuotas, impresiones visibles y créditos.
2. Aplicar `services/delivery/credits_v12.sql` y `services/delivery/viewability_v12.sql`, en ese orden, después de autorización.
3. Desplegar `services/delivery/supabase-edge/index.ts` como función `taskflow-ads-delivery` (con verificación Firebase interna) conservando el comportamiento de los demás endpoints.
4. Integrar la interfaz V12 y verificar la página real; confirmar reportes y movimientos del saldo con una campaña de ensayo **sin activar cargos reales**.
5. No modificar datos reales ni lanzar sin la orden expresa del usuario.

Los cambios de esta versión no afectan PayPal, cuentas administrativas, campañas publicadas existentes ni los módulos de TaskFlow fuera del flujo publicitario.

### V12.3 — campañas con varios formatos

Una campaña mantiene su ID, presupuesto, facturación diaria, segmentación, fechas y frecuencia. Cada creativo declara su propio `placement`: `banner`, `entry` o `interaction`. Los creativos antiguos heredan el formato de campaña. `multi_placement_v12_3.sql` añade la correspondencia privada, conserva la selección histórica, verifica formato/creativo y devuelve métricas de eventos por formato real. No se autorizan metas contractuales nuevas en campañas mixtas mientras no exista cálculo de inventario verificable por formato. Despliegue coordinado: migración, Edge, puente TaskFlow compatible, y por último administrador ADS. No se crean campañas secundarias ni se multiplica el presupuesto.

### V12.5 — cálculo automático y distribución visual
Referencia propuesta: 20 impresiones por Q1 (Q0.05 por impresión). Presupuesto diario: estimación por día y meta del período inclusivo si hay fecha final. Sin fecha final no solicita cupo total. Límite de 10 millones; la interfaz señala el límite. No modifica facturación ni promete entrega sin inventario comprobado. Se conserva la meta histórica cuando no cambia presupuesto ni período. El servidor recalcula las metas nuevas (`impressionPricingVersion:1`). No publicar sin LANZAR.
