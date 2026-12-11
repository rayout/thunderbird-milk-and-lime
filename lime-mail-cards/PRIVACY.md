# Privacy / Конфиденциальность

## English

Milk & Lime theme does not run scripts, read mail or contact external services.
Lime Mail Cards processes displayed message metadata, existing local previews, tags and local contact photos
inside Thunderbird. Tag changes use Thunderbird's native mechanism and may synchronize to the mail server.
Optional automatic tagging reads bounded, available local message bodies and headers from working received-mail folders. No AI or remote classification service is used and missing bodies are not downloaded. Native tags can synchronize through the mail server. Rules and manual corrections (Message-ID and tag choices) are stored in profile preferences; ownership and reason codes are stored in the local message database. Turning tagging off stops processing and leaves existing labels in place. The local ownership record can be lost when a folder database is rebuilt; profile-level manual corrections remain.

For GitLab comments, the profile stores the account key, notification sender, project ID, object type and ID, and the times of assignment and removal. Redmine comments use the assignee in each notification. Neither rule stores comment text or fetches conversation history.

Optional nickname matching reads local contact nicknames for configured notification senders. Nicknames are not sent to the logo service. An avatar is not proof of sender identity.

No telemetry, advertising or developer-operated server is used. New installations do not perform automatic
logo lookup. If you enable it, DuckDuckGo receives the correspondent's domain, your IP and normal HTTP
connection information. No full email addresses, names, subjects or bodies are sent by that lookup.
DuckDuckGo is an independent service; its availability and handling of received requests are outside this project's control.

Settings, manually assigned images and bounded logo caches are stored in the extension's local storage.
Previews are held in bounded memory caches, not copied to a new on-disk mail archive.
You can disable online lookup, clear the logo cache and remove image assignments in settings.
Turning lookup off does not itself erase existing cached domains; use the cache reset button if needed.

The Experiment permission grants unrestricted access to Thunderbird and the computer. The behavior above
describes this implementation, not a technical sandbox guarantee. Review the source and trust the distributor.

## Русский

Тема Milk & Lime не запускает скрипты, не читает почту и не обращается к внешним сервисам.
Lime Mail Cards обрабатывает сведения отображаемых писем, локальные превью, метки и фото контактов внутри Thunderbird.
Изменения меток выполняются штатным механизмом и могут синхронизироваться с почтовым сервером.
Необязательная авторазметка читает ограниченные фрагменты доступных локальных тел и заголовков из рабочих папок полученной почты. ИИ и внешнего сервиса классификации нет; отсутствующие тела не скачиваются. Штатные метки могут синхронизироваться через почтовый сервер. Правила и ручные исправления (Message-ID и выбранные метки) хранятся в настройках профиля; принадлежность автоматической метки и код причины — в локальной базе письма. Выключение останавливает обработку, оставляя назначенные метки. Пересоздание базы папки может удалить сведения о принадлежности метки; ручные исправления в настройках профиля сохраняются.

Для GitLab в профиле сохраняются ключ учётной записи, адрес отправителя, номер проекта, тип и номер задачи, время назначения и снятия исполнителя. Для Redmine используется исполнитель из каждого уведомления. Правила не сохраняют текст комментариев и не запрашивают историю переписки.

Сопоставление по псевдониму включается для выбранных адресов уведомлений и использует локальные контакты. Псевдонимы не отправляются сервису логотипов. Аватар не подтверждает личность отправителя.

Телеметрии, рекламы и сервера разработчика нет. В новой установке автоматический поиск логотипов выключен.
При его включении DuckDuckGo получает домен корреспондента, IP и обычные сведения HTTP-соединения.
Полные адреса, имена, темы и текст писем для поиска логотипов не отправляются.
Доступность DuckDuckGo и обработка полученных им запросов не контролируются этим проектом.

Настройки, свои картинки и ограниченный кэш логотипов хранятся локально в расширении.
Превью кэшируются в памяти; новая дисковая копия почты не создаётся.
В настройках можно выключить поиск, сбросить кэш и удалить назначенные картинки.
Выключение поиска само по себе не удаляет кэш доменов — при необходимости используйте сброс кэша.

Разрешение Experiment даёт полный доступ к Thunderbird и компьютеру. Описанное поведение — свойства реализации,
а не ограничения песочницы. Устанавливайте расширение только из доверенного источника.
