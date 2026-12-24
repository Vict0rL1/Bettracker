# BetTracker · Handoff

Estado a 2026-12-24. Este repositorio contiene solo BetTracker: su código, sus
migraciones, sus tests y su CI. Lo que hace la app y cómo se instala está en
el `README.md`; aquí están las reglas, las decisiones y su porqué. (Hasta
octubre de 2026 vivía en la carpeta `bettracker/` del repositorio
`Vict0rL1/s`; se movió con todo su historial.)

## Reglas del proyecto

Las fijó el dueño del proyecto y siguen vigentes:

- Sin acceso a Supabase desde el código de trabajo. Cada cambio de esquema
  va en una migración nueva (`supabase/migrations/005_…`, `006_…`) y
  `supabase/schema.sql` se actualiza a la par, siempre re-ejecutable. Las
  migraciones las corre el dueño. Nunca pedir la clave `service_role`.
- Migraciones solo aditivas. Las filas antiguas, las cachés offline antiguas
  (`hydrateBet`) y los CSV exportados antes deben seguir funcionando.
- Mantener intacto el modo offline (escrituras optimistas, outbox,
  reconcile) y añadir tests para cada rama nueva de esa lógica.
- Semántica que no cambia: `amount` es el resultado neto, no el pago, y un
  `stake` nulo significa "no registrado".
- Cada feature funciona offline vía outbox, tiene sus textos en en y es,
  tests unitarios y al menos una comprobación e2e. Los ajustes por usuario
  viven en la tabla `user_settings` y se cachean offline.
- Preguntar antes de: quitar Electron, cerrar o fusionar cualquier PR, o
  cualquier cambio que pueda perder datos.
- Tras cada bloque de trabajo: `npm test`, `npm run build` y la suite e2e en
  verde, commit con mensaje claro y un informe corto (qué cambió, cómo se
  probó, dudas).
- **Menos es más.** Sin páginas, gráficos, indicadores ni dependencias
  nuevas porque sí; el + redondo es el único botón de añadir.
- **El color es solo para el dinero** (verde gana, rojo pierde, ámbar espera);
  todo lo demás va en tintas neutras (`docs/design-2026-11.md`).
- Publica el dueño, a mano. Ningún secreto en el repositorio ni en una
  variable `VITE_`.

## Qué hay que hacer a mano

Todo está paso a paso en el README; el orden importa:

1. **Migraciones**, en el editor SQL de Supabase, de la 002 a la 010 en orden.
   Para saber cuáles faltan, pegar `supabase/check_migrations.sql` (solo lee y
   contesta «yes» o «NO»). `supabase/schema.sql` es lo mismo en un solo
   archivo. Todas son aditivas y se pueden repetir.
2. **Lectura con IA (opcional)**: la Edge Function `extract-expenses`, con la
   clave de Anthropic solo en sus secretos y la lista `EXTRACT_ALLOWED_USERS`
   (README, «AI reading of receipts»). Solo hay que volver a desplegarla cuando
   cambia algo bajo `supabase/functions/`.
3. **Publicar**: `npm run build` y arrastrar `dist/` a la página **Deploys** del
   sitio de Netlify que ya existe; soltarlo en la lista de sitios crea otro con
   otra dirección, y la app instalada seguiría apuntando a la antigua. En
   Supabase, Authentication → URL Configuration, la dirección publicada va en
   **Site URL** (de ella dependen los correos de confirmación y de contraseña).
4. **Los dispositivos se actualizan solos** al abrir la app, o al volver a ella
   sin nada a medias (`lib/appUpdate.ts`). El escritorio se reinstala.

### Si una migración falta

Migrar antes de publicar es lo cómodo, pero al revés tampoco se pierde nada: lo
que la base no puede aceptar espera en el dispositivo («Falta actualizar · n en
cola»), con un aviso por episodio, y sale solo en cuanto corre la migración. No
hay que cerrar sesión entretanto: borra la cola.

| Falta | Qué pasa |
| --- | --- |
| 003, 004 | Altas y ediciones de apuestas esperan. Un trigger de la 003 deja que una app antigua siga escribiendo. |
| 005 | Ingresos y retiradas esperan; el bankroll cuenta sin ellos. |
| 006 | Editar una apuesta gratis perdida la convierte en push. |
| 007 | Un alta reintentada puede resucitar una fila borrada en otro dispositivo. |
| 008 | La vista Gastos avisa y guarda en el dispositivo; presupuestos y moneda, desactivados. |
| 009 | Altas y ediciones de gastos esperan; la vista dice qué archivo falta. |
| 010 | Nada espera: solo falta la casilla «Se repite cada mes», y una copia con gastos que se repiten no se restaura hasta que corre. |

Lo comprueba `supabase/tests/` contra un Postgres de verdad.

## Cómo probar

Para verla sin Supabase ni `.env`: `npm run demo` (http://localhost:5172).
Entra ya con sesión y sin datos, contra un backend falso que guarda todo en
el navegador; funciona igual que contra Supabase, sin conexión incluido.
Una barra arriba dice que es la demo, con "Empezar de cero" (doble clic) y
"Cargar datos de ejemplo": dos meses de apuestas y de gastos de una persona
inventada, para ver la app llena antes de meter nada propio (pregunta antes
si la demo ya tiene datos, y recarga en la misma vista).
Tras cerrar sesión, cualquier email y una contraseña de 6 caracteres o más
vuelven a entrar. En el móvil, por la URL `Network`, también funciona.

```bash
npm ci
npm test            # 1809 tests unitarios en 69 archivos (vitest)
npm run typecheck   # web + escritorio + e2e
npm run build       # PWA en dist/
npm run test:e2e    # 392 comprobaciones Playwright, sin backend (puertos 4183, 4182 y 4181)
bash supabase/tests/run.sh   # migraciones y schema.sql contra un Postgres real
npm run check:rates # el servicio de tasas de cambio DE VERDAD (necesita internet; no está en el CI principal)
# La Edge Function de la lectura con IA (opcional; npx descarga Deno):
npx --yes deno@2.9.6 check --config supabase/functions/extract-expenses/deno.json supabase/functions/extract-expenses/index.ts
```

El `deno check` de la función se ejecutó en la etapa 2 de los gastos y pasó
(Deno 2.9.6, contra los tipos reales de `@anthropic-ai/sdk@1.8.0` y
`@supabase/supabase-js@2.110.7`; una copia con campos mal escritos falló con
10 errores, así que comprueba de verdad). Detrás de un proxy con certificado
propio hace falta `DENO_CERT` apuntando a él. El CI lo repite en cada PR.
Ninguna prueba llama a Anthropic
ni a Supabase: la lectura con IA de la demo y de la suite e2e la contesta el
servidor falso. Tampoco al servicio de tasas de cambio: lo contesta el
harness (opción `fx`). Lo único que habla con él es `npm run check:rates`
(`scripts/check-rates.mjs`), que lee sus respuestas con el mismo
`lib/fx.ts` de la app y tiene su propio workflow
(`.github/workflows/rates-contract.yml`, a mano y en los PR que tocan las
tasas). Pasó en GitHub el 24 de diciembre de 2026; en este entorno no llega
al host y solo lo dice.

CI (`.github/workflows/ci.yml`) corre en cada PR y en cada push a `main`:
escaneo de secretos con gitleaks, tests y build, la Edge Function con Deno, el esquema SQL contra un Postgres de usar y
tirar, y la suite e2e.

`supabase/tests/run.sh` monta la base de tres formas: (A) el esquema con el
que se publicó la app (`supabase/tests/original_schema.sql`) con filas,
subido con las migraciones 001→010, cada una dos veces (y, tras cada una,
comprueba que `supabase/check_migrations.sql` dice «yes» justo para las que
ya han corrido); (B) lo mismo subido
con `schema.sql` dos veces; (C) una instalación desde cero con `schema.sql`
dos veces y todas las migraciones encima, con filas escritas como las
escribe una versión antigua (sin `status`). En A y B comprueba el backfill;
en C, el trigger; en las tres, las escrituras de versiones antiguas y
nuevas, las constraints y, para `bankroll_moves` y las tres tablas de gastos
(sección 11 de `checks.sql`; la 12 es la 009: las tres columnas del gasto en
otra moneda, sus cinco constraints, una app anterior que no las nombra; la 13
es la 010: las dos columnas de los gastos que se repiten, sin FK), la
regla de conflicto, la cascada al borrar el
usuario y las policies ejercidas como un usuario
conectado (rol `authenticated`, que crea `stubs.sql`; por eso necesita un
superusuario, como el `postgres` de CI: hace falta crear el rol y luego
poder hacer `set role` a él). Luego compara las tres estructuras (tablas,
columnas, constraints, índices, policies, trigger y función, y qué publica
realtime; el orden de las columnas aparte, que migraciones aditivas no
pueden igualar). Necesita
`psql`, `createdb`, `dropdb` y `pg_dump` con las variables `PG*` apuntando a
un servidor donde pueda crear bases (todas se llaman `bettracker_test_*`).
En local, como root: `su postgres -c 'bash supabase/tests/run.sh'`.

La suite e2e construye a `dist-e2e/`, sirve con `vite preview` e inyecta un
mock de Supabase (`window.__supabaseMock`) más una caché sembrada en
`localStorage`, de modo que lo que se ejercita es el camino real offline de la
app. Con `backend: 'live'`, `'behind'` o `'behind-005'` el mock es un
pequeño servidor en memoria (apuestas, ajustes e ingresos/retiradas; altas,
ediciones con la regla de conflicto, borrados, upserts; latencia y caída de
conexión opcionales) para probar la sincronización de verdad. Es el mismo
que usa `npm run demo` (`src/renderer/src/demo/fakeSupabase.ts`), con su
estado bajo `e2e:` en vez de `demo:`; `e2e/demo.spec.ts` prueba la demo tal
cual se construye (`npm run demo:serve`, en el puerto 4182). `'behind'` es
una base sin la 004 ni la 005; `'behind-005'`, con la 004 y sin la 005
(`e2e:migrated-005` la "ejecuta"); `'behind-008'`, con la 004, la 005 y la
007 y sin la 008 (`e2e:migrated-008`); `'behind-009'`, con todo hasta la 008
y sin la 009 (`e2e:migrated-009`: sin ella las lecturas de gastos no traen
las tres columnas y una escritura que las nombre recibe PGRST204);
`'behind-010'`, con todo hasta la 009 y sin la 010 (`e2e:migrated-010`: las
lecturas no traen `repeats` ni `repeat_of`, una lectura que los selecciona
recibe 42703 y una escritura que los nombra, PGRST204). La opción
`fx` hace que el harness conteste por el servicio de tasas de cambio
(`api.frankfurter.dev`; por defecto 1 USD = 1,4 CAD, con modos `fail`,
`offline`, `unsupported`, `garbage` y `delayMs`; `setFx` lo cambia a mitad
de prueba y `fxRequests` da lo pedido). **Sin `fx`, una petición a ese host
hace fallar la prueba**, y el Chromium de la suite tampoco puede resolver su
nombre (`playwright.config.ts`): ninguna prueba toca la red. La opción `moves` siembra la caché de
ingresos y retiradas del dispositivo (sin ella, el dispositivo nunca los ha
cargado); `expenses`, `cards` y `budgets`, las de gastos, tarjetas y
presupuestos (con `moves` y sin ellas valen `[]`; `null`, ninguna caché);
`view: 'expenses'` abre en la vista Gastos; `ai` dirige la lectura con IA
falsa (`rows`, `fail` con un código, `hold`, `ignoreAbort`), y el harness
exporta `TINY_PNG`, `scanFile` y `bigPng` (un recibo de 1200×1600 dibujado en
la página). Para abrir cada cosa como lo hace el usuario: `addBet` y
`addExpense` (el + de abajo a la derecha), `openScan` (el + y el «Escanear
recibo» de la hoja) y `openExpenseSettings` (menú ☰ → Ajustes de gastos). En este entorno hizo falta `NO_PROXY='*'` para que
Playwright llegara a `localhost`; en CI no.

## Historia

El detalle está en cada PR y en sus commits.

| PR | Fecha | Qué trajo |
| --- | --- | --- |
| — | oct 2026 | Estados y cuotas, sincronización sin conexión, bankroll, importación y copia de seguridad, dos auditorías de sincronización. |
| 6 | 18 nov | Rediseño «Graphite Ledger» y la vista Gastos, con lectura de recibos. |
| 7 | 18 nov | Gastos pagados en otra moneda. |
| 8 | 19 nov | Pulido 2.0: moneda por gasto al escanear, casino, cabecera más simple. |
| 9 | 19 nov | Ajustes en el iPhone. |
| 10, 11 | 30 nov, 1 dic | Casino por balance, gastos que se repiten, enlaces `?add=`, y su revisión. |
| 12 | 24 dic | Revisión a fondo: actualización sin página en blanco, restaurar gastos, cambio de día con la app abierta, y este orden de documentos. |

## Decisiones tomadas y por qué

- **El `.env` se comprueba antes de usarlo** (`src/shared/supabaseEnv.ts`):
  - `npm run build` (y el de escritorio) se para si la URL o la clave no
    pueden funcionar o publicarían un secreto, y dice qué poner. `npm run
    dev` y `preview` solo avisan, y la app enseña lo mismo en la pantalla de
    configuración, en vez de quedarse en blanco (una URL sin `https://` hacía
    que supabase-js lanzara un error al cargar). La demo no se comprueba;
  - detecta: URL sin `https://`, la del panel, la cadena de conexión de
    Postgres (lleva la contraseña), una ruta de la API detrás, los ejemplos
    sin cambiar, la clave secreta o `service_role`, una clave cortada o con
    comillas o espacios, algo que no es una clave (el JWT secret) y una clave
    anon de otro proyecto que el de la URL (lo que Supabase llama "Invalid
    API key"). Una clave publishable no lleva su proyecto: ese caso sale al
    iniciar sesión, con el mensaje que dice qué clave poner;
  - la clave recomendada es la publishable (`sb_publishable_…`). La anon
    antigua funciona, pero Supabase retira las claves antiguas a finales de
    2026: el build lo avisa. La variable sigue llamándose
    `VITE_SUPABASE_ANON_KEY`, para no romper los `.env` que ya existen;
  - el idioma de lo que imprime el build es el de la terminal (`LANG`).
- **Los errores de inicio de sesión salen en palabras** (`auth/authErrors.ts`):
  clave rechazada, sin conexión, contraseña mal, correo sin confirmar, cuenta
  ya existente, demasiados intentos, registro desactivado y correo no
  aceptado, en en y es. Se guardan tal cual y se traducen al mostrarlos; lo
  que no se reconoce sale con las palabras de Supabase, como antes.
- **Auditoría de sincronización (seis defectos, todos con test que los
  reproduce con el código anterior):**
  1. *Reintentar una importación pisaba ediciones nuevas.* El upsert de
     `addBets` sobrescribía las filas que ya habían llegado (y bajaba su
     `updated_at`). Ahora la operación guarda `done` (filas confirmadas,
     por lotes de 250), el reintento empieza después y usa `ON CONFLICT DO
     NOTHING`: una fila que ya está se queda como la tiene el servidor.
     `applyOutbox` y `reconcile` muestran la del servidor. El Deshacer de un
     borrado sigue siendo un alta normal (no pasa por aquí).
     `supabase/tests/checks.sql` (9) lo comprueba con RLS en Postgres.
     Cada lote confirmado pasa a la copia del servidor en ese momento
     (`landImport`) y la importación solo muestra las filas sin confirmar:
     una fila que llegó y se borró en otro dispositivo no vuelve. Solo puede
     volver una del lote que estaba en vuelo cuando se cortó. Las lecturas no
     esperan al envío (y una lista larga se lee por páginas): una que salió
     antes de que llegara un lote, una alta, una edición o un borrado vuelve
     con eso puesto encima (`confirmedLog`), en apuestas y en movimientos.
     Si no, las filas del lote desaparecían y una apuesta borrada volvía
     hasta la siguiente lectura.
  2. *Varias pestañas se pisaban la cola.* Cada una escribía la cola que
     leyó al arrancar. Ahora la cola guardada es la verdad: cada cambio es
     leer-modificar-escribir bajo un candado entre ventanas (Web Locks,
     `bettracker:queue:<cola>:<usuario>`), y solo una ventana la vacía a la
     vez (`bettracker:drain:…`), leyéndola antes de cada operación y
     enviando la versión guardada al marcarla `sent`. Las demás se enteran
     por el evento `storage`. Apuestas, movimientos y ajustes. Mismas
     claves y formato: nada que migrar. Sin Web Locks (http en la red
     local) el candado es solo de la ventana, como antes.
     El candado solo no basta: localStorage no es coherente entre procesos
     del navegador (cada ventana lee su copia, y la escritura de otra le
     llega un momento después), así que quien toma el candado podía leer la
     cola de antes de la última escritura y devolverla (en Chromium, tres
     ventanas a toda velocidad perdían una de cada cinco). Cada escritura
     bajo un candado sube una versión, en localStorage
     (`<candado>:version`) y en IndexedDB (`bettracker-locks`, que todas
     leen al día); el siguiente espera a que su copia la tenga antes de
     leer (como mucho 2 s, por si alguien borró el almacenamiento a mano).
     Sin IndexedDB lee enseguida, como antes. El drenado lee la cola igual
     (`fresh()`). Test: `e2e/resilience.spec.ts`, tres ventanas con el
     `store.ts` real (servidor de desarrollo).
     Una petición sin respuesta completa (cuerpo incluido) se abandona a los
     30 s (`lib/timeoutFetch.ts`, en `global.fetch` del cliente) y cuenta
     como sin conexión: si no, una ventana colgada se quedaba el candado de
     vaciado y ninguna otra sincronizaba. Si IndexedDB tarda más de 3 s en
     abrirse, la ventana sigue sin versiones mientras tanto y las usa desde
     que abre.
  3. *Un fallo al guardar se daba por guardado.* La caché se puede perder
     (`writeExpendable`); la cola no (`writeDurable`): si no cabe, se tiran
     las cachés y se reintenta, y si aun así falla la cola se queda en la
     ventana (`held`), sigue sincronizando, el aviso lo dice y el toast no
     dice "añadida". "Reintentar" la guarda cuando hay sitio, y también la
     lista de rechazadas si tampoco cupo (entonces cuenta en el aviso). Lo retenido
     es la lista de cambios hechos en la ventana, que se reaplican sobre la
     cola guardada en cada intento: lo que otras guardaron se queda y lo que
     esta quitó (una operación enviada, una apuesta borrada) no vuelve. Por
     eso cada cambio busca por id y decide una sola vez qué quita: la marca
     `sent` lleva el intento que la puso (`sentBy`, opcional) y solo ese
     intento la quita, el progreso de una importación no retrocede, la
     cabeza que se marca al arrancar se decide una vez (`markHeadSent`) y
     los ajustes se combinan campo a campo por hora (`editSettings`).
     "Volver a enviar" solo quita de la lista lo que la cola guardó: con
     la cola solo en la ventana, lo reenviado sale del aviso pero sigue
     guardado en la lista hasta que la cola se guarda o eso sale de ella
     (enviado, o rechazado otra vez en su propia entrada).
  4. *Errores temporales tiraban la cola.* `describeError` guarda status y
     código (`SyncError`). 5xx, 408, 429 y códigos PGRST000–003, 08…, 40001,
     40P01, 53…, 57P01–03, 57014 → `'retry'` con espera creciente (1 s, 2 s…
     hasta 2 min, ±20 %; un 429 empieza en 5 s); 401, clave o JWT →
     `'paused'`; solo un rechazo definitivo saca el cambio, a la lista de
     rechazadas (`bettracker:refused:<usuario>`, `moves-refused`), visible
     tras recargar, con "Volver a enviar" y "Descartar". Un alta rechazada
     (no como duplicada: una que llegó responde así y se lee de vuelta), en
     el intento que sea, se lleva lo que se encoló detrás para su apuesta
     (ediciones y borrado, hasta un Deshacer que la crea de nuevo), y entra
     en la lista antes de salir de la cola; lo que se pliega en ellas o se
     encola para la apuesta mientras tanto sale con ellas, y la entrada se
     reescribe. "Volver a enviar" encola primero
     y luego quita de la lista; cada entrada se pliega antes
     (`requeueRefused`: un alta y su borrado no son nada) y una edición
     rechazada no pisa una más nueva de la misma apuesta, ni su borrado
     (`requeueOp`). "Cerrar sesión" cuenta también las rechazadas antes de
     borrarlas. Cada parada limpia los motivos de la anterior en la
     insignia (solo el estado: cada aviso se dice una vez por episodio), y
     los ajustes pendientes también salen en ella; una lectura que funciona
     no da por enviado un ajuste que sigue fallando. Una primera
     lectura fallida se repite con el temporizador (`retryPlan`), como en
     movimientos y ajustes; lo confirmado antes de esa primera lectura se
     muestra aparte (`foldApplied`), sin contar como leído ni guardarse en
     caché como la lista entera. Sesión terminada → insignia "Sesión cerrada",
     "Volver a entrar" sin borrar la cola, y el aviso de cada cambio dice
     que se sincronizará al volver a entrar.
     Cada lectura y cada envío dicen para qué cuenta son
     (`signedInUserId(asUser)`): con la sesión de otra cuenta cuenta como
     sin sesión, así que una sincronización de A que sigue en marcha cuando
     entra B no lee las filas de B ni manda los cambios de A como B. Lo que
     esa sincronización traiga se descarta (los hooks comparan con
     `userRef`), y tras cerrar sesión nada de esa cuenta se vuelve a
     guardar en el dispositivo hasta que entre otra vez (`clearUserData`,
     `markSignedIn`). Cerrar sesión en una ventana la cierra también en las
     demás (`signedOutElsewhere`, en `AuthProvider`), aunque Supabase no se
     lo diga (sin conexión y con el token caducado no lo hace, ni la demo):
     si no, seguían mostrando la cuenta y lo que cambiaban no se guardaba.
  5. *Un rechazo de ajustes borraba un parche más nuevo.* Ahora cualquier
     respuesta solo liquida lo que se envió (`afterSettingsAnswer`): lo
     editado mientras tanto sigue pendiente y sale enseguida. Un ajuste se
     ve en pantalla en cuanto se cambia, antes de que acabe de guardarse.
     El parche guarda la hora de cada campo (`fieldEditedAt`, opcional: los
     guardados por versiones anteriores no la tienen), así que un campo
     vuelto al mismo valor mientras el envío estaba fuera también sigue
     pendiente si ese envío perdió contra otro dispositivo.
  6. *Un `max-rows` menor truncaba el historial.* `readAll` avanza por las
     filas recibidas y para con el total contado (o, sin total, con una
     página vacía). Apuestas y movimientos.
- **Puertos de la suite e2e**: 4183 (build), 4182 (demo), 4181 (dev), en
  `e2e/urls.ts`; ninguna spec lleva una URL fija.
- **El correo de confirmación vuelve a la app**: `signUp` pide
  `emailRedirectTo` = la dirección actual (solo http/https; Supabase la usa si
  está en Redirect URLs, si no, su Site URL). Un enlace caducado o ya abierto
  (los escáneres de correo los abren antes) deja el error en la dirección;
  la pantalla de entrada lo dice en en y es y lo quita de la dirección.
- **Sin sesión, la cola espera** (`data/session.ts`, `SignedOutError`):
  cerrar sesión en un dispositivo cierra la de todos (`signOut` es global), y
  cuando la sesión de otro caduca y no se puede renovar, supabase-js manda
  las peticiones como nadie. Antes, eso tiraba lo que hubiera en cola: un
  alta fallaba ("You are signed out") y se descartaba, una edición o un
  borrado no encontraban la fila y salían de la cola, y una lectura volvía
  vacía y borraba la copia del dispositivo. Ahora cada lectura y cada envío
  piden antes la sesión; sin ella, o con una clave que Supabase no acepta o
  un JWT caducado (`isAuthError`), el cambio se queda en cola, en pausa
  (`'paused'`), y sale tras el siguiente inicio de sesión. Un rechazo de RLS sigue
  siendo un rechazo: con la sesión pedida antes, ya no viene de esto.
- **En el móvil** (revisado con capturas a 320, 360, 390 y 430 px, en los dos
  temas y los dos idiomas):
  - nada puede ensanchar la página: el calendario y la rejilla usan
    `minmax(0, 1fr)`, y la tarjeta de inicio de sesión se encoge;
  - en el calendario, los días con solo apuestas abiertas llevan un punto
    ámbar en vez de la palabra;
  - los campos van a 16 px para que iOS no haga zoom;
  - los botones táctiles miden al menos 32–36 px, y las casillas del
    historial tienen 44 px alrededor;
  - el + deja libre el final de la página;
  - se respetan las zonas seguras (notch, barra de inicio), con una franja
    tras el reloj para que el texto no pase por debajo;
  - el historial deja fijas a la derecha las acciones de cada fila, y la barra
    de selección flota abajo en vez de empujar las filas;
  - las cuotas americanas y fraccionarias abren el teclado completo (el
    numérico del iPhone no tiene signo menos ni barra);
  - en pantallas táctiles, el diálogo del día no pone el cursor en el stake al
    abrirse;
  - `e2e/mobile.spec.ts` vigila todo esto.
- Tabla `entries` conservada; "bet" en código e interfaz.
- Push y void fuera del denominador del ROI (devuelven el stake).
- `result` en un CSV ajeno significa estado si tiene palabras, importe si
  tiene números y no hay columna de importe.
- Última edición gana por hora de edición, sin columna de versión.
- Cuotas siempre guardadas en decimal; el formato es solo de entrada y
  presentación.
- Rango de fechas por dispositivo (no por usuario): es una vista, no un dato.
- Deshacer re-añade con el mismo id a través del outbox; por eso un segundo
  borrado de una apuesta restaurada conserva su `delete` en cola (bug
  encontrado y corregido en la feature 8).
- Semana de domingo a sábado, como el calendario.
- Import CSV de cuotas: las fracciones (`3/2`) y los precios con signo
  (`+150`, `-110`, `-110.00`, `+2,500`) dicen su formato; un número sin signo
  es decimal, salvo dos casos ambiguos: un valor entero desde 100 (`150` o
  `150.00` puede ser +150 sin el `+`, que Excel quita, o una cuota decimal de
  150, y así la escriben nuestras propias exportaciones) y `1,200` (miles o
  coma decimal). Se decide una vez por archivo y para las dos columnas de
  cuota: un export nuestro (se reconoce por su cabecera) es decimal, salvo
  que alguien haya escrito a mano cuotas americanas en él; una cabecera que
  nombra el formato manda; si no, precios con signo válidos y ningún
  decimal → americano; decimales válidos y ningún signo → decimal; ambos →
  esa línea se informa en vez de adivinar; ninguno → si hay algún `1,200`,
  decimal (coma decimal, como la caja de cuota), y si no, el formato de
  cuota del usuario. Solo cuenta como pista una cuota que se puede guardar
  (`storableOdds`): una errata no inclina el archivo.
- Una cuota se valida ya redondeada a 3 decimales, como la guarda la base
  (`storableOdds`, en `lib/validate.ts`): 1.0004 se marca inválida en el
  formulario y se rechaza en el import, en vez de pasar y que la base la
  rechace como 1.000 (lo que tiraba el import entero).
- La cola quita cada operación enviada por su `opId`, nunca por posición.
  Una operación que ya salió una vez queda marcada `sent` (guardado con la
  cola): haya respondido o no, puede estar en el servidor, así que nadie la
  reescribe ni la cancela; una edición o un borrado de esa apuesta hechos
  después se encolan detrás, y una edición se funde solo en la última
  operación sin enviar de esa apuesta. La cabeza de la cola al arrancar
  cuenta como enviada: una versión anterior no guardaba `sent` y su cola es
  idéntica (cuesta como mucho una petición de más).
- Si el servidor rechaza para siempre un alta en su primer intento (y no
  como duplicada), la apuesta no llegó a existir: se van con ella las
  ediciones encoladas para esa apuesta (solo podrían fallar, con un falso
  aviso de conflicto). Los borrados y un Deshacer detrás se quedan (borrar
  una fila que no existe no hace nada; el Deshacer es otra decisión del
  usuario). Tras un intento anterior (pudo llegar) o en una importación
  (pudo llegar un trozo) solo sale la operación rechazada. Si en su primer
  intento la base la rechaza por falta de migración, se desmarca `sent`:
  no se aplicó, así que borrarla aún la cancela.
- Un `update` rechazado por la regla de conflicto no avisa de "edición más
  reciente en otro dispositivo" si queda detrás otra operación de este
  dispositivo para esa apuesta: esa tiene la última palabra.
- Un alta lleva como `updated_at` la hora de su contenido en el dispositivo
  (la del registro o la de la última edición fundida en ella), no el
  `now()` del servidor: así una edición hecha mientras el alta viajaba no
  parece más antigua, y la regla de conflicto compara siempre horas de
  dispositivo.
- Una operación que la base rechaza porque le falta una migración se queda
  en la cola (como sin conexión) en vez de descartarse; cada cola
  (apuestas, ajustes, ingresos y retiradas) da el aviso una vez por episodio
  (hasta que una petición pasa o la cola se vacía), no en cada reintento.
  `data/drain.ts` decide qué sale de la cola y qué se queda, qué muestra la
  insignia, cuándo repetir el aviso, dónde va una fila que llega antes de la
  primera lectura (`foldApplied`) y qué hace el reintento lento
  (`retryPlan`); los hooks guardan el estado y aplican esas decisiones.
- El signo de un importe se valida ya redondeado a céntimos, como se
  guarda: 0.004 es un push de 0.00, no una ganada de 0.00.
- Las lecturas completas (apuestas e ingresos/retiradas) van por páginas
  (`data/readAll.ts`): Supabase devuelve como mucho 1.000 filas por
  petición y corta el resto sin avisar, así que con más de 1.000 apuestas el
  historial, el P/L y el bankroll perdían las más nuevas.
- Una casilla de ajustes o del bankroll inicial sigue al valor guardado
  hasta que el usuario escribe en ella (`useBox`), y al cerrar solo se
  guarda si la tocó: así un ajuste que se carga o cambia en otro dispositivo
  con el diálogo abierto no se pisa al cerrarlo.
- Ingresos y retiradas en su propia tabla y su propia cola, con las mismas
  reglas que las apuestas (`enqueueOp`, `drainOutbox`, `headAsSent` son
  genéricos por tipo, sin copiar cuerpos): en una cola compartida, uno
  frenado por la 005 frenaría todas las apuestas de detrás. Una lectura que
  no encuentra la tabla es "aún no hay ninguno", sin aviso; solo una
  escritura frenada avisa, una vez. Un movimiento que llega al servidor
  antes de la primera lectura se sigue mostrando, pero no se guarda en
  caché como si fuera la lista entera.
- El bankroll tiene tres estados: *cargando* ("…", mientras no han cargado
  en este dispositivo los ajustes y los movimientos), *sin configurar*
  ("—", sin inicial ni movimientos) y conocido. Así una primera apertura
  offline no enseña una cifra falsa. Cubre siempre todas las apuestas, sea
  cual sea el rango; se calcula en céntimos enteros.
- La nota del 5 % compara en céntimos (`stake × 20 > bankroll`): justo el
  5 % no es "más del 5 %", y el porcentaje mostrado redondea hacia arriba
  cuando está por encima (5.1 %, nunca "5.0 % · más del 5 %"). Ocupa
  siempre su línea, para que los botones de debajo no se muevan al
  escribir. En el modal del día solo aplica a apuestas de hoy en adelante o
  pendientes, y al editar mide contra el bankroll de antes de esa apuesta.
- Gráfico de bankroll como vista aparte (P/L o Bankroll), nunca con un
  segundo eje; marcas redondas (`niceScale`) y puntos unidos en recto,
  porque un ingreso es un salto, no una pendiente.
- Las unidades son solo de presentación (`moneyFormat`, `useMoney`): un
  único tamaño para todo el historial; quitar el tamaño apaga las unidades
  en el mismo parche, para que ponerlo luego no las encienda por sorpresa.
- Los montos de ajustes se validan ya redondeados (`parseMoneyBox`): un
  valor que la base rechazara tiraría el parche entero. De paso, un límite
  de pérdidas de 0.004 ya no se envía como 0 (rechazado) sino como "sin
  límite". Las casillas de ajustes y del bankroll guardan lo escrito también
  al cerrar con Esc o pulsando fuera.
- Ingreso/Retirada y "en juego" en español; los avisos que nombran uno u
  otro tienen clave propia por el género. El aviso de "guardado offline"
  en español es neutro ("se guarda en este dispositivo").
- La 003 se editó en su sitio (en vez de añadir una 005) para meter el
  trigger de compatibilidad, porque aún no se había ejecutado en ningún
  sitio; así el trigger existe desde el momento en que `status` pasa a ser
  obligatorio. La regla de "migraciones nuevas para cada cambio" sigue
  valiendo para todo lo ya aplicado.
- **Gastos: una capa de sincronización genérica** (`data/rowTable.ts`,
  `data/rowStorage.ts`, `data/useRowSync.ts`) para gastos, tarjetas y
  presupuestos, con las mismas piezas que los movimientos (`useOpQueue`,
  `drainOutbox`, registro de confirmaciones entre pestañas, lectura que no
  encuentra la tabla = ninguno todavía) pero sin lotes ni restauraciones.
  `useMoves` no se tocó: copiarlo tres veces habría triplicado el código, y
  refactorizarlo habría puesto en riesgo lo que ya funciona. Cada tabla tiene
  su cola, su caché y su canal (`bettracker:<nombre>…:<uid>`), así que una
  frenada no frena las demás, y un solo aviso de «falta actualizar» vale para
  las tres.
- **`expenses.card_id` sin clave foránea.** Las tarjetas y los gastos van
  por colas distintas: un gasto puede llegar al servidor antes que su
  tarjeta, y con una FK se rechazaría para siempre. Un id sin tarjeta se
  muestra como «Sin tarjeta». Borrar una tarjeta con gastos la archiva; solo
  se borra de verdad cuando la lista de gastos está cargada y leída en esta
  sesión y ninguno la usa.
- **Ids de presupuesto deterministas** (`lib/stableId.ts`, a partir de
  usuario, ámbito y destino): dos dispositivos que ponen el mismo
  presupuesto sin conexión acaban en una sola fila (`unique (user_id, scope,
  target)`); el alta que choca aplica su valor si es más reciente. El
  algoritmo está congelado por un test con valores fijos.
- **Moneda solo de los gastos, sin conversión.** `user_settings.expense_currency`;
  las apuestas siguen en dólares y las unidades nunca se aplican a gastos.
  Cambiarla solo cambia cómo se escriben los mismos números (la app lo dice),
  con una excepción: un gasto pagado en la moneda que ahora es la principal
  cuenta por lo que se pagó en ella (`inMain`). No se guarda en qué moneda
  estaba la app cuando se anotó cada gasto: uno sin original es un número de
  «la principal», la que sea hoy.
  Se activa solo con prueba de que existe la 008 en esa sesión (una lectura
  o escritura de las tablas que funcionó): un parche con la columna contra
  una base sin ella frenaría todos los ajustes.
- **IA vía Edge Function, con la clave en sus secretos y lista de
  permitidos.** La clave de Anthropic nunca llega a la app (el build se para
  si ve una `VITE_*ANTHROPIC*` o un valor `sk-ant-`). La función comprueba
  la sesión del usuario (`auth.getUser`) y `EXTRACT_ALLOWED_USERS` (sin ella,
  nadie), sin reintentos del SDK y con un plazo de 108 s, por debajo de los
  115 s de la app, para no facturar dos veces. El prompt, el esquema JSON y
  la validación están en un módulo sin imports (`src/shared/expenseExtraction.ts`)
  que comparten la función, la app (que vuelve a validar la respuesta) y los
  tests. Las tarjetas se mandan como pistas (nombre, últimos 4, tipo), nunca
  sus ids: el cliente decide la tarjeta.
- **`deno.json` con `"lock": false`.** Sin eso, cada `deno check` escribe un
  `deno.lock` en el repositorio. Las dependencias directas ya van fijadas en
  el import (`npm:@anthropic-ai/sdk@1.8.0`, `npm:@supabase/supabase-js@2.110.7`);
  versionar un lock fijaría también las transitivas con su hash, y es una
  decisión aparte, ahora que el CI ya pasa `deno check`.
- **Restaurar gastos** (`lib/restoreExpenses.ts`) sigue las reglas de las
  apuestas: solo añade. De la misma cuenta, con sus ids (dos veces el mismo
  archivo no añade nada); de otra, ids nuevos, con tarjetas, series y
  presupuestos apuntando a los nuevos. Un alta de una copia lleva `keep`: si el
  servidor ya tiene esa fila, se queda como está allí. Van por sus propias
  colas, así que el historial solo guarda sus ids y su sello, y lo que se ve de
  ellos se lee de las filas, no de un estado aparte. Los importes no se
  convierten nunca; si la moneda de la copia es otra, la revisión lo dice.
- **Un gasto mensual tiene un id por serie y mes** (`occurrenceId`): dos
  dispositivos que apuntan el mismo escriben una sola fila. Si ya está cuando
  se guarda, se avisa en vez de añadir otro.
- **«Hoy» sale de `useToday`** (`lib/today.ts`): la app instalada queda abierta
  días, y los periodos, el mes en pantalla y lo que se repite tienen que
  cambiar a medianoche y al volver a ella.
- **Las partes que se cargan aparte** (Gastos, sus hojas y los gráficos) van en
  `LoadBoundary`: si un archivo ya no está porque se publicó otra versión, la
  página se recarga una vez o falla solo esa parte. Las de Gastos se piden un
  momento después de abrir (`lib/lazyPart.ts`), para que el primer toque en +
  no caiga en la fila de detrás.
- **Un aviso que nadie pidió no quita un «Deshacer» a la vista**: espera su
  turno (`sayAfter` en `App.tsx`).
- **El precio exacto de una cuota** (`exactOdds`): la base guarda 3 decimales,
  y −110 (1,90909…) quedaba en 1,909, así que $110 ganaban $99.99. Al resolver
  se usa el precio que esa cuota representa en el formato del usuario, si solo
  uno se guarda así. Desde −317 varios comparten los 3 decimales y se usa el
  guardado, que puede fallar por centavos; arreglarlo pide más decimales en la
  base.

### Importar, restaurar y Deshacer

- Son **operaciones durables** (`data/operations.ts`): cada parte se escribe en
  el historial con lo que va a encolar (`prepared`), se encola y se marca
  (`queued`). Cualquier ventana reanuda lo que quedó a medias, una sola vez,
  bajo el candado de la operación.
- Todas las filas de un lote llevan el mismo `updated_at`, su **sello**, que en
  el servidor es su recibo: Deshacer borra solo las que aún lo tienen, en la
  misma sentencia. El historial guarda qué dijo el servidor de cada fila y de
  cada ajuste; `lib/batchStatus.ts` no deduce nada de una cola vacía.
- Cada respuesta lleva su **generación** (el sello, o la hora de la escritura
  de ajustes): una respuesta tardía de un envío anterior no completa el nuevo.
- Entre pestañas, las confirmaciones van en un registro numerado
  (`data/confirmed.ts`); una lectura que no puede verificarse se repite.
- Límites conocidos: el historial es de cada dispositivo; una importación de
  otra cuenta que se queda a medias muestra lo ya añadido como posible
  duplicado; y una parte que el almacenamiento no dejó guardar se pierde si se
  cierra esa ventana (el lote lo dice y ofrece elegir el archivo otra vez).

### Bankroll y ajustes

- «Mostrar en unidades» se sincroniza entre dispositivos y vive en Ajustes;
  los importes se escriben siempre en dólares.
- El bankroll inicial es lo que había antes de la primera apuesta. Ingresos y
  retiradas no van en el CSV, que es solo de apuestas.
- Los ajustes comparten una sola hora por fila: un cambio hecho sin conexión
  puede perder contra otro ajuste cambiado después en otro dispositivo (se
  avisa). Solo ellos tienen un diario mientras esperan el candado.

### Relojes y lápidas

- Gana la última edición por la hora del dispositivo: uno con el reloj
  adelantado gana conflictos hasta que lo corrige, y a uno con la hora bien se
  le puede rechazar una edición de esa fila, con aviso.
- La 007 guarda una fila pequeña por cada registro borrado. Limpieza opcional:
  `delete from public.deleted_rows where deleted_at < now() - interval '1 year';`

## Pendiente

- **Por comprobar en vivo** (aquí no hay acceso): el correo de contraseña
  olvidada y el atajo de iOS con los enlaces `?add=`.
- **Límite diario de lecturas con IA**: el único tope duro es el límite de gasto
  del workspace de Anthropic.
- **Versiones mayores** por decidir: Vite 8, Vitest 5, TypeScript 7, Electron
  45, electron-vite 6, vite-plugin-pwa 2 y @vitejs/plugin-react 6. Los avisos
  que quedan en `npm audit` son de herramientas de desarrollo y salen con
  Vitest 5; lo que se publica no tiene ninguno.
- **Escritorio**: `isOurs()` en `src/main` acepta cualquier `file://`.
- **Cambiar de cuenta en un dispositivo** cuya sesión caducó deja la copia local
  de la primera hasta que esa cuenta cierre sesión allí.

## Mapa de archivos

```
src/shared/types.ts                 Bet, BetInput, Settings, OddsFormat, BankrollMove, MoveInput, Expense, ExpenseCard, ExpenseBudget
src/shared/supabaseEnv.ts           comprueba VITE_SUPABASE_URL y _ANON_KEY (el build y la app); rechaza una clave de Anthropic
src/shared/expenseExtraction.ts     lectura con IA: categorías, prompt, esquema JSON, validación (app, función y tests)
src/renderer/src/auth/authErrors.ts los rechazos de Supabase Auth, en palabras (en y es)
src/renderer/src/lib/
  stats.ts      resumen, ROI, CLV, breakdown por tag/banda/día/mes
  bands.ts      bandas de cuota (único lugar)
  odds.ts       conversión y parseo de formatos
  range.ts      rangos de fecha + persistencia
  bulk.ts       planes de edición masiva y su inverso
  pending.ts    apuestas abiertas, orden y "pasada"
  lossLimit.ts  niveles del límite mensual
  bankroll.ts   bankroll actual, serie diaria, nota del 5 %, avisos de movimientos
  format.ts     formato de dinero en dólares o unidades (+ money.ts, el contexto)
  chartView.ts  vista del gráfico (P/L o Bankroll) y marcas redondas
  useBox.ts     casilla de dinero que sigue al valor guardado hasta que se escribe
  quick.ts      valores por defecto del registro rápido (cada lado: deportes y casino)
  casino.ts     jugadas de casino: cuándo una apuesta lo es, el juego, sus etiquetas, la apuesta que se guarda
  uuid.ts       ids nuevos, también por http en la red local (sin crypto.randomUUID)
  csv.ts        export/import con guardas de fórmula
  strings.ts, i18n.ts
  view.ts       vista Apuestas o Gastos, recordada por dispositivo
  categories.ts, stableId.ts            categorías de gasto; ids deterministas de presupuesto
  currency.ts   formato de la moneda de los gastos (símbolo estrecho la principal; con código lo pagado en otra)
  fx.ts         tasas de cambio, la parte pura y sin imports: URL, lectura de la respuesta, conversión, caché
  expenseFx.ts  gasto en otra moneda: las casillas de tasa e importe convertido y lo que se guarda
  spend.ts      gasto del mes, proyección, comparación con el mes anterior, presupuestos, datos del gráfico, filtros,
                comercios ya escritos y cómo se archivó cada uno la última vez
  expenseForm.ts, expenseReview.ts      la hoja de gasto (importes como se teclean; el comercio trae su categoría
                                        y tarjeta); la revisión de lo leído por la IA
  cardMatch.ts  tarjeta por últimos 4 dígitos o nombre
  expenseCsv.ts CSV de gastos
  restoreExpenses.ts                    restaurar gastos, tarjetas y presupuestos de una copia, y su Deshacer
  appUpdate.ts, lazyPart.ts             pasar a la versión nueva sin molestar; partes que se cargan aparte
  today.ts, intent.ts, download.ts      el día de hoy con la app abierta; enlaces ?add=; guardar un archivo
  batchStatus.ts                        cómo va una importación, una restauración o su Deshacer
  repeat.ts     gastos que se repiten cada mes: cuándo toca una plantilla, su fecha, la marca, la hoja rellena
  scanImage.ts, scanImageDom.ts         la imagen a escanear: tamaño, tipo, JPEG
src/renderer/src/demo/
  fakeSupabase.ts   el Supabase falso de la demo y de la suite e2e
  start.ts          entrada de `npm run demo` (va delante de main.tsx)
  demo.ts           usuario de la demo, "Empezar de cero" y si la demo tiene datos
  sample.ts         "Cargar datos de ejemplo": dos meses de apuestas y gastos, siempre los mismos, fechados desde hoy
src/renderer/src/data/
  bets.ts, offline.ts, useBetSync.ts      apuestas: servidor, caché, outbox
  settings.ts, useSettings.ts             ajustes: lo mismo en pequeño
  moves.ts, useMoves.ts                   ingresos y retiradas: servidor y sincronización
  readAll.ts                              leer todas las filas, por páginas
  drain.ts                                vaciar la cola: qué sale y qué se queda
  errors.ts                               leer un fallo: sin conexión, en pausa, reintentar, falta migración, rechazo
  session.ts                              ninguna petición de las filas de un usuario sin su sesión
  store.ts                                las colas en el almacenamiento, compartidas entre ventanas con candado
                                          y versión en IndexedDB; lo retenido se reaplica
  useOpQueue.ts                           una cola de operaciones (apuestas o movimientos): candados, rechazadas
  rowTable.ts, rowStorage.ts, useRowSync.ts, rowOps.ts
                                          gastos, tarjetas y presupuestos: servidor, almacenamiento y sincronización
  expenseSpecs.ts, expenses.ts            las tres tablas descritas para esa capa
  expenseLast.ts                          última tarjeta, categoría y otra moneda usadas en el dispositivo
  fxRates.ts                              tasas de cambio: la petición, la caché del dispositivo, qué se usa sin conexión
  extract.ts                              llamada a la Edge Function extract-expenses
  migration010.ts, repeatLater.ts         si la base tiene la 010 (y se recuerda); «Ahora no» de este mes
  confirmed.ts, operations.ts, oneAtATime.ts  confirmaciones entre pestañas; operaciones durables; turnos de envío
  casinoBalance.ts                        último balance de cada sitio, en este dispositivo
src/renderer/src/lib/betForm.ts     los problemas de cada casilla, en palabras; rechazos
src/renderer/src/lib/importPlan.ts  revisión de una importación: duplicados, huella del archivo
src/renderer/src/lib/backup.ts      copia completa: formato, validación, plan de restauración
src/renderer/src/lib/useMedia.ts    media queries (tarjetas del historial en móvil)
src/renderer/src/data/drafts.ts     borradores de los formularios
src/renderer/src/data/imports.ts    lotes de importación (para deshacerlos)
src/renderer/src/auth/NewPassword.tsx  contraseña nueva desde el enlace de recuperación
src/renderer/src/index.css    todo el estilo: tokens grafito arriba, móvil al final (docs/design-2026-11.md)
src/renderer/src/assets/fonts/   Inter Variable (woff2) y su licencia OFL
src/renderer/src/components/
  DataDialog (importar/exportar/copias), FirstRun (primeros pasos), FieldError,
  QuickAdd, SettingsDialog, PendingPanel, RangeBar, LossBanner,
  HistoryTable (selección + barra masiva), DayModal (cuota de cierre),
  Breakdown (seis pestañas), HeroStats (tarjetas CLV y Bankroll), Toast (acción),
  BankrollDialog, StakeNote, BalanceChart (vista Bankroll), DemoBanner,
  ViewTabs (Apuestas | Gastos), Paged, LoadBoundary, useDialog (foco y Escape de los diálogos)
src/renderer/src/components/expenses/
  ExpensesView, SpendSummary, SpendChart(+Inner), BudgetsPanel, CategoryBreakdown,
  ExpenseList, ExpenseSheet, ScanPanel, ScanReview, ExpenseSettings, CardsEditor,
  BudgetEditor, CurrencyPicker, useRates (las tasas que pide una hoja o una revisión), fxText,
  CategoryIcon (los once iconos de categoría), RepeatsDue («Se repiten este mes»)
e2e/*.spec.ts                       392 comprobaciones (mobile.spec.ts: el móvil;
                                    setup.spec.ts y login.spec.ts: el .env y el inicio de sesión;
                                    resilience.spec.ts: pestañas, almacenamiento, fallos del servidor,
                                    importación cortada, lecturas tardías, paginación, ajustes en vuelo;
                                    expenses.spec.ts y expenses-sync.spec.ts: los gastos;
                                    expenses-fx.spec.ts: los gastos en otra moneda)
e2e/urls.ts                         los puertos de la suite (E2E_PORT, E2E_DEMO_PORT, E2E_DEV_PORT)
supabase/migrations/0{02,03,04,05,06,07,08,09,10}_*.sql, supabase/schema.sql
supabase/check_migrations.sql       consulta de solo lectura: qué migraciones tiene ya el proyecto
scripts/check-rates.mjs             `npm run check:rates`: el servicio de tasas real, leído con lib/fx.ts
.github/workflows/rates-contract.yml  ese chequeo, aparte del CI (a mano y en PR que tocan las tasas)
supabase/functions/extract-expenses/ la Edge Function de la lectura con IA (index.ts, deno.json)
supabase/config.toml                ajustes de la CLI: sin la comprobación JWT de la pasarela para esa función
docs/expenses-2026-11.md            los gastos: decisiones, datos, sincronización, IA, pruebas, pendientes
docs/design-2026-11.md              el diseño: tokens, tintas, tipografía, movimiento
docs/casino-2026-11.md              las jugadas de casino en Apuestas: datos, qué se comprobó, decisiones
supabase/tests/                     el esquema contra un Postgres real
```
