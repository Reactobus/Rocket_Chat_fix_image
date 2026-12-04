# Звонки в Rocket.Chat через свой Jitsi

Аудио- и видеозвонки в Rocket.Chat (`srv771799.hstgr.cloud`) идут через свой сервер Jitsi Meet. Кнопка звонка —
в Rocket.Chat, сам разговор — в Jitsi, открытом внутри клиента Rocket.Chat. Встроенные звонки Rocket.Chat Voice
(модуль лицензии `teams-voip`) на плане Starter недоступны.

## Схема

```text
Клиент Rocket.Chat ──► Rocket.Chat (приложение Jitsi выдаёт ссылку с токеном JWT)
        │
        └─► https://rocket-call.swgaming.dev  (A -> 95.164.91.247, DNS у Hostinger)
              CCR2116: .247:443 -> reverse-proxy :8443, сертификат rocket-call-acme -> 172.30.21.57:80
              CCR2116: .247 udp/10000 -> 172.30.21.57:10000 (голос и видео)
                       jitsirocket 172.30.21.57: docker-jitsi-meet (web, prosody, jicofo, jvb)
```

## Сервер Jitsi — `jitsirocket` (172.30.21.57)

- ВМ Ubuntu 24.04, 4 vCPU / 4 GB (документация Jitsi: 4 GB — минимум для небольших звонков). В простое занято
  ~1.2 GB, контейнеры Jitsi ~570 MB. Вход `ssh react@172.30.21.57` по ключу, sudo по паролю (NOPASSWD снят 2026-12-04): пароль — поле `pass` записи
  Bitwarden «ssh react». По ssh без терминала — одним `sudo -S -p '' -k bash -s`, пароль первой строкой stdin, скрипт
  следом (`docs/patching.md`, шаг 0); в интерактивном терминале — обычный `sudo`. Команды ниже с `sudo` — тело такого скрипта
  (под root `~` — это `/root`, поэтому пути `/home/react/...`).
- `~/docker-jitsi-meet` — релиз `stable-11248`, запуск `docker compose up -d` (под root), автозапуск через политику
  `restart` контейнеров и включённый `docker.service`.
- `.env` (права 600, секреты только там):
  - `CONFIG=/home/react/.jitsi-meet-cfg` — **абсолютный путь**: с `~` и `docker compose` под root тома уезжают в `/root`;
  - `HTTP_PORT=80`, `DISABLE_HTTPS=1`, `ENABLE_HTTP_REDIRECT=0` — TLS снимает роутер;
  - `PUBLIC_URL=https://rocket-call.swgaming.dev`, `JVB_ADVERTISE_IPS=95.164.91.247,172.30.21.57`;
  - `ENABLE_AUTH=1`, `AUTH_TYPE=jwt`, `ENABLE_GUESTS=0`, `JWT_APP_ID=rocketchat`, `JWT_APP_SECRET=<64 hex>`;
  - `XMPP_MUC_MODULES=muc_auto_end_alone` — свой модуль Prosody, см. «Завершение звонка».
- Каталоги томов создаются от uid 1000 (`react`) по списку `CONFIG}/...` из `docker-compose.yml` текущего релиза.
- Вход только по токену: Prosody принимает `iss` = `JWT_APP_ID`, любой `aud`, обязательна комната.

### Завершение звонка

Модуль [`jitsi/mod_muc_auto_end_alone.lua`](../jitsi/mod_muc_auto_end_alone.lua) лежит на сервере в
`~/.jitsi-meet-cfg/prosody/prosody-plugins-custom/` и подключён через `XMPP_MUC_MODULES` в `.env`. Конференция
закрывается сразу, как только в ней остаётся один участник, если до этого их было хотя бы двое: собеседник положил
трубку — у второго звонок тоже заканчивается. Звонящий, который ждёт ответа один, не затрагивается. Служебные участники
(jicofo, jibri, jigasi) не считаются.

- Проверка, что модуль загружен: `docker compose logs prosody | grep auto-end` -> `auto-end-alone loaded`;
  каждое закрытие — строка `auto-end-alone: <комната> has 1 participant(s) left, ending the conference`.
- Правка модуля: заменить файл, затем `docker compose restart prosody` (обрывает идущие звонки).
- Отключить: убрать `muc_auto_end_alone` из `XMPP_MUC_MODULES`, затем `docker compose up -d prosody`.
- Если участник пропал без выхода (закрыл приложение, пропала сеть), Prosody узнаёт об этом по таймауту соединения,
  и звонок закроется позже.

## Публикация на CCR2116

Подробно — `mikrotik_expert/docs/doc_topology/nat.md` и `ip_public.md`.

| Что | Где |
|---|---|
| `/ip reverse-proxy` `sni=rocket-call.swgaming.dev -> 172.30.21.57:80`, `certificate=rocket-call-acme` | вход через общий `.247:443 -> 8443` (NAT 1) |
| dstnat `.247` udp/10000 -> 172.30.21.57 (NAT 2) и srcnat `Jitsi media from jitsirocket leaves as 95.164.91.247` | медиа для клиентов из интернета |
| Hairpin: NAT 3-4 (`in-interface-list=!WAN`), input `reverse-proxy 8443 ... from any source`, forward `Jitsi media to jitsirocket from any source` | клиенты из сети DC (.20/.21/MGMT) и телефонного VPN `172.30.99.0/24` |
| Сертификат `rocket-call-acme` (Let's Encrypt) | продление RouterOS за 18 дней до конца; порт 80 открывает скрипт `acme-port80-windows`, имя есть в его `:foreach` |

Офис (.25), склад (.17) и Batumi DC (.35) ходят к `.247` через интернет и попадают на WAN-правила.

## Rocket.Chat

- Маркетплейс (иконка-витрина в верхнем ряду боковой панели) -> **Jitsi** (2.1.1): Domain `rocket-call.swgaming.dev`,
  SSL вкл., Use Authentication Token вкл., Application ID `rocketchat`, Application Secret = `JWT_APP_SECRET` из `.env`.
- Настройки -> Conference Call: Default Provider **Jitsi**, Mobile Ringing вкл. (экспериментально).
- Звонок вдвоём — кнопка в личке; групповой — та же кнопка в канале / группе / команде / личке на 3+: в комнате
  сообщение «Call ongoing» с кнопкой Join.
- При входе в звонок микрофон включён, камера выключена, что бы ни попросил клиент: это делает
  [`jitsi/custom-config.js`](../jitsi/custom-config.js) на сервере Jitsi (см. ниже), Rocket.Chat для этого не патчится.
  Образ `8.9.0-patched` ещё содержит прежний патч сервера №4 (`mic: true` в `VideoConference.join`), он дублирует
  `custom-config.js` и уйдёт со следующей сборкой образа.

### `custom-config.js` на jitsirocket

Приложение Jitsi в Rocket.Chat добавляет в ссылку `#config.prejoinConfig.enabled=false`. Jitsi, увидев в ссылке
отключённый экран предпросмотра, входит без микрофона и камеры (`disableInitialGUM`), что бы ни было в
`config.startWithAudioMuted`: защита от чужих ссылок, включающих микрофон без предпросмотра. У нас вход только по токену
из Rocket.Chat, поэтому защита снята:

- экран предпросмотра выключен в самом Jitsi (`config.prejoinConfig.enabled = false`), ключ `config.prejoinConfig*`
  убирается из адреса до того, как его прочитает Jitsi;
- микрофон всегда стартует включённым, камера — выключенной: в адресе ставятся `config.startWithAudioMuted=false` и
  `config.startWithVideoMuted=true` вместо того, что прислал клиент (мобильное приложение при приёме звонка кнопкой в
  push просит `mic=false`). Значения по умолчанию в конфиге не помогают — их перебивают сохранённые в браузере
  настройки Jitsi, значения из адреса — нет.

Где лежит и как применяется:

- постоянная копия — `~/.jitsi-meet-cfg/web/custom-config.js`: контейнер `web` при старте копирует `/config` в
  `/run/web/config` и дописывает `custom-config.js` в конец `config.js`;
- без перезапуска (идущие звонки не рвутся): срезать в работающем контейнере прежний блок (он в конце `config.js` и
  начинается строкой с `rc-local: Rocket.Chat calls`) и дописать новый; nginx вставляет `config.js` в страницу при
  каждом запросе, действует со следующего входа:

  ```bash
  cd /home/react/docker-jitsi-meet
  W=$(docker compose ps -q web)
  docker exec $W sed -i '/rc-local: Rocket.Chat calls/,$d' /run/web/config/config.js
  docker exec -i $W sh -c 'cat >> /run/web/config/config.js' < /home/react/.jitsi-meet-cfg/web/custom-config.js
  ```
- проверка: `curl -s http://127.0.0.1/config.js | grep -c "rc-local: Rocket.Chat calls"` -> `1`; в звонке микрофон
  включён без нажатия;
- откат: удалить `~/.jitsi-meet-cfg/web/custom-config.js`, затем `docker compose restart web` (на перезапуске web
  идущие звонки переподключаются).

## Как ведут себя клиенты

| Клиент | Поведение |
|---|---|
| Мобильное приложение | Jitsi во встроенном WebView, ставить ничего не нужно; если установлен Jitsi Meet — откроется в нём. Плашка входящего — только когда приложение на экране, иначе push |
| iPhone с заблокированным экраном | push — обычное уведомление с кнопками, ответить можно только после разблокировки; звонок снимается через ~30-40 с без ответа (сервер — 40 с, приложение звонящего — 10 попыток по 3 с) |
| Мобильное приложение, «не доходит звонок» | приложение молча игнорирует новый входящий, пока в нём висит прошлый незакрытый входящий; лечится перезапуском приложения |
| Десктоп (Windows) | с 4.3.0 Jitsi в отдельном окне внутри приложения; до 4.10.0 на Windows вход мог зависать на загрузке — обновлять клиент |
| Браузер | новая вкладка; разрешить микрофон и камеру |

## Диагностика

- Серый экран / `Error code -8 timeout` у клиента: клиент не дошёл до `.247`. Проверить, из какой сети он ходит
  (IP сессии в `rocketchat_sessions`), и что запросы есть в access-логе web Jitsi.
- Логи: `cd /home/react/docker-jitsi-meet && docker compose logs --since 30m web|prosody|jicofo|jvb`.
  Вход по токену — `Authenticated as …@meet.jitsi` (prosody); участники — `Member joined` (jicofo).
- Изнутри сети: `curl https://rocket-call.swgaming.dev/` с RNA или jitsirocket -> 200; снаружи — с srv771799.
- Счётчики на CCR2116: `/ip firewall nat print stats where comment~"Jitsi|Hairpin"`.

### Проверка звонка тест-клиентом

Любую правку звонков (`custom-config.js`, модуль Prosody, `.env`, релиз Jitsi) проверять до и после
выпуска скриптом [`jitsi/test/jitsi_e2e.mjs`](../jitsi/test/jitsi_e2e.mjs): два headless-участника входят по такой же
ссылке, как строит приложение Jitsi, скрипт печатает микрофон и камеру звонящего и проверяет, что звонок закрылся
после того, как второй положил трубку. Чтение кода и параметров ссылки — не проверка.

На jitsirocket (скрипт и, при проверке нового конфига, файл — в `/home/react/jitsi-test/`); тело скрипта
для `sudo -S -p '' -k bash -s` (под root, пароль — первой строкой stdin, `docs/patching.md`, шаг 0):

```bash
cd /home/react/jitsi-test
SECRET=$(grep "^JWT_APP_SECRET=" /home/react/docker-jitsi-meet/.env | cut -d= -f2-)
docker run --rm --ipc=host -e JWT_SECRET="$SECRET" -e MIC=true -e CAM=on -v /home/react/jitsi-test:/t -w /t \
  mcr.microsoft.com/playwright:v1.48.0-noble node jitsi_e2e.mjs
```

- Ожидается: `mic":"on"`, `camera":"off"`, `disableInitialGUM":false`, затем `caller joined=false after ~500 ms`,
  код выхода 0. С `MIC=false` (так ссылку строит мобильное приложение при приёме из push) — тоже `mic":"on"`.
- `-e CUSTOM_CONFIG=/t/<файл>.js` — подставить файл в конец `config.js` только для теста, не трогая сервер: так
  проверяется новый `custom-config.js` до выкладки.
- Секрет передаётся переменной и не печатается. Тестовые комнаты — `rocketchattest<время>`.
