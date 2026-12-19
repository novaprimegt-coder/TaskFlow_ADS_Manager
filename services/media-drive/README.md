# TaskFlow ADS — Google Drive storage adapter

Drive stores the private original for every new image, GIF and video. Only the server holds Drive credentials.

- GitHub Pages: interface and repository.
- Supabase: current delivery, financial and audience data. Current Firestore catalog and synchronization remain intact until an explicit verified transition.
- Firebase: authenticate the advertiser with verified Firebase ID token; never trust UID supplied by the browser.
- Google Drive: originals in a dedicated authorized folder, private by default. No anonymous sharing or public folder permission is created.

Configure DRIVE_CLIENT_ID, DRIVE_CLIENT_SECRET, DRIVE_REFRESH_TOKEN, DRIVE_FOLDER_ID in a server-side secret manager, not in the repository or browser. Scope: https://www.googleapis.com/auth/drive.file. The owner's explicit OAuth consent with offline access is required. External Testing refresh tokens expire after 7 days. A folder created by another OAuth client may not be authorized under drive.file: verifyFolder must succeed; use Google Picker to grant this client access or create an app-owned folder after authorization. Never silently widen scope to full Drive.

Adapter supports resumable sessions, 256 KiB alignment, chunks up to 8 MiB, 500 MiB limit, metadata/owner verification, private range reads. Session URLs are credentials and must be kept server-side.

Test with `node --test services/media-drive/*.test.mjs`.

## Renovación del permiso de Drive · ADS 12.30

1. Mantén el mismo cliente web de Google, en producción, con el alcance `drive.file`. Registra la URI HTTPS exacta de la función `taskflow-ads-media-drive-v1212` con el sufijo `/google-return`. Conserva la carpeta privada que creó la aplicación.
2. Instala `index.ts`, `drive-client.mjs` y `drive-renewal.mjs` juntos. El servidor utiliza la conexión privada `SUPABASE_DB_URL` con TLS y Vault. El proceso normal lee el permiso al renovar el acceso. La rotación explícita de las credenciales de entorno tiene prioridad sobre un permiso asociado a la configuración anterior.
3. Solo el operador habilita una sesión de reconexión. Genera 32 bytes aleatorios en hexadecimal y guarda en Vault el secreto temporal `taskflow_ads_drive_reconnect_v1` con un objeto JSON. El campo `key` contiene el SHA-256 del texto hexadecimal, `folder` el SHA-256 del identificador de la carpeta original marcada por la aplicación y `until` el vencimiento en milisegundos de Unix. Usa una vigencia corta. Los dos resúmenes van en hexadecimal minúsculo. No registres enlaces, códigos ni permisos en el repositorio.
4. El titular abre en privado la URL de la función con el sufijo `/reconnect?ticket=<valor aleatorio>` y acepta en Google desde el mismo navegador. El servidor valida sesión, estado, PKCE, renovación y propiedad de la carpeta antes de sustituir el permiso en Vault y consumir la sesión en una transacción. Un intento fallido conserva el permiso anterior. Ante un enlace vencido, prepara una nueva sesión.
5. Comprueba la escritura y la lectura de un archivo privado de prueba. Al volver a ADS, los originales pendientes de la misma cuenta pueden reanudarse sin volver a elegir archivo. La campaña necesita su verificación de reproducción y la acción de publicar. Los cambios de cuenta detienen los reintentos.

## Live authorization check (2026-12-10)
The server renewed the owner's OAuth token successfully. The previous configured folder was not visible under drive.file; a private app-owned folder was created and verified. The adapter resolves only a unique folder with appProperties taskflowPurpose=adsMediaV1212 if the configured folder returns 404. No broader scope is requested. A real 68-byte PNG upload was completed, verified and read with a byte-range HTTP 206; returned bytes matched the source. The diagnostic asset alone was moved to Trash and the temporary diagnostic endpoint disabled. This is a storage transport test, not a production campaign or full-size media performance test. The current OAuth token was issued in Testing mode and expires after seven days; renew after publishing the OAuth app. No credentials or folder IDs are committed.

## Playback order

Wait for the Drive receipt, then verify the same file through an expiring owner preview. Store the stable playback URL only. If playback fails, try Firebase once the Drive checks finish, then Vercel Blob only if both playback paths are unavailable. Missing authorization or a missing receipt preserves the draft for retry. Legacy campaigns keep their validated URLs and any verified Full HD renditions.

## Entrega de prueba 1229 · 18 de diciembre de 2026

**Preparación.** La versión base es TaskFlow_ADS_Manager `b49657f`. El servicio requiere el registro de subidas, la columna `content_sha256` de la migración de rotación, Supabase y las credenciales de Drive ya descritas. Revalida la autorización OAuth del entorno y la carpeta privada. La comprobación histórica de diciembre no demuestra que el token siga vigente. Mantén las credenciales fuera de los archivos públicos. Si Google responde `invalid_grant`, el servicio devuelve `DRIVE_RECONNECT`. Conserva los trabajos pendientes y evita reservas de archivos sin autorización. La cuenta propietaria debe volver a otorgar el permiso `drive.file` al mismo cliente OAuth. Actualiza el secreto del servidor, comprueba la carpeta y reanuda desde la misma cuenta. No pegues tokens en interfaces de usuario ni registros.

**Orden de instalación tras la autorización.** Actualiza primero `taskflow-ads-media-drive-v1212` junto a `drive-client.mjs`. Permite `x-upload-grant` en CORS únicamente desde el origen de ADS. Los clientes anteriores conservan el transporte con Firebase. Para destinos internos instala también el esquema y las funciones de Comunidades de TaskFlow_Sistem antes de publicar `taskflow-ads-delivery`. Revisa que el catálogo público y el destino privado coincidan y que la cuenta comercial autorizada pueda consultar el servicio. Instala la interfaz, los dos workers y el archivo de versión en la misma revisión.

**Transporte.** Al guardar o lanzar se conserva el archivo y su identificador de versión en la misma transacción de IndexedDB. Los borradores antiguos adquieren su identificador al abrirse. Tras autenticar al titular, el servidor autoriza durante dos horas el envío de bloques y la consulta del estado de una sola subida. El permiso temporal no habilita vista previa, alta ni publicación. La sesión de Drive queda exclusivamente en el servidor.

El worker usa un ámbito aislado `./ads-transfer/` y carece de manejador de navegación. Combina eventos prolongables, sincronización en segundo plano donde esté disponible y reanudación al volver a la red o a la cuenta. Usa bloques de 1 a 8 MiB, dos vías coordinadas mediante Web Locks si existen, verificaciones del desplazamiento y una reserva de servidor por archivo. Si se pierde la respuesta comprueba los bytes confirmados. Ante una sesión de Drive caducada, primero busca la copia final por identificador único en la carpeta privada y verifica identidad, metadatos y tamaño. Solo si falta la copia reinicia desde el archivo local con la misma reserva.

El archivo exacto ya almacenado se reconoce por SHA-256, propietario, ubicación, MIME y tamaño hasta 500 MiB. El cálculo grande se ejecuta por partes en un worker local. El indicador separa recepción en Drive y reproducción. En una página oculta, esta última comprobación continúa al volver. Tras cerrar y abrir el navegador, abre el borrador para completar la verificación y confirmar la publicación. Una transferencia aceptada por Drive no autoriza por sí sola el lanzamiento. Se conserva el orden Drive, Firebase y finalmente Blob de emergencia.

**Límites comprobables.** Requiere HTTPS, almacenamiento local disponible y autorización inicial del servidor. Si el navegador carece de worker o almacenamiento, la interfaz puede seguir en primer plano. El sistema operativo puede suspender procesos, conexiones o sincronización al bloquear la pantalla. Un cierre forzado, eliminación de datos o revocación de permisos impide prometer ejecución continua. No se ha probado el contenedor Android físico. Antes del lanzamiento, valida el dispositivo real y Drive de pruebas con Wi-Fi, datos móviles, modo ahorro, bloqueo, pérdida de red y reingreso. Si se exige continuidad incluso al suspender el navegador, hace falta integrar una transferencia nativa en el proyecto móvil correspondiente.

**Pruebas locales.** Con Node, Playwright y Chromium, ejecuta `node tests/drive-background.browser.mjs` y `node tests/community-target.browser.mjs`. Con `TF_TEST_MEDIA` apuntando al directorio de muestras de TaskFlow se añaden PNG, GIF y WebM válidos. `TF_DRIVE_STRESS=1` incluye una transferencia sintética de 203 786 953 bytes y pérdida de respuesta. Se sustituye el proveedor externo. Para regenerar el worker de huellas usa `@noble/hashes@1.8.2` y `esbuild@0.25.12`.

```sh
esbuild services/media-drive/digest-worker.mjs --bundle --platform=browser --target=es2020 --legal-comments=none --banner:js='// @noble/hashes 1.8.2 · MIT · See services/media-drive/noble.LICENSE' --outfile=ads-drive-digest.js
```

**Reversión.** Detén nuevas subidas, conserva los borradores y espera la confirmación de las transferencias pendientes. Restaura primero la interfaz previa y después el adaptador anterior cuando ya no haya permisos en uso. Retira únicamente el registro de worker del ámbito de transferencias de ADS. No borres el almacenamiento del sitio, los archivos de Drive ni los registros de campañas.
