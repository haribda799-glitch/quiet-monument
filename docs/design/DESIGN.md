# Sunlit Archival Herbarium — Design System (`sunlit-archival-herbarium`)

Единая актуальная дизайн-система проекта **Quiet Monument**, зафиксированная исключительно на основе пяти текущих экранов на холсте:
- **Monument Cover** (`docs/design/stitch/sunlit_archival_herbarium_ivan_petrovich_sokolov/code.html`)
- **Stories Drawer** (`docs/design/stitch/sunlit_archival_herbarium_stories_drawer/code.html`)
- **Entry Cover** (`docs/design/stitch/sunlit_archival_herbarium_entry_cover/code.html`)
- **Keeper Workspace** (`docs/design/stitch/sunlit_archival_herbarium_keeper_workspace/code.html`)
- **Sealing & Ownership Deed** (`docs/design/stitch/sunlit_archival_herbarium_sealing_ownership_deed/code.html`)

> [!IMPORTANT]
> HTML-файлы в `docs/design/stitch/` являются **исключительно read-only визуальными референсами**; любые плейсхолдер-ссылки и поля внутри них (например, `https://keepsake.family/pass/...` или email-инпуты для Trusted Successor) НИКОГДА не переопределяют контракты безопасности, криптографии, приватности и данных из `ARCHITECTURE.md` (включая передачу ключа только в фрагменте `/r/<relicId>#k=<BASE58_DEK>` и запрет на хранение PII в блокчейне).

---

## 1. Философия и визуальный язык
Тактильная немелованная хлопковая бумага тёплого оттенка (`#F4F1E8`) с мягким полуденным солнечным светом и тенью листвы в правом верхнем углу. Вместо траурных штампов (чёрных рамок, тёмного гранита, счётчиков просмотров) используется спокойная музейная типографика, бумага слоновой кости и камерный ботанический ритуал памяти («Hold to Remember»).

---

## 2. Цветовая палитра (Color Tokens)

### Фоны и поверхности
| Роль | Токен | Значение | Использование |
| :--- | :--- | :--- | :--- |
| Основной фон | `cotton` / `light-surface` | `#F4F1E8` | Базовая хлопковая бумага на всех экранах |
| Приподнятый лист | `archival-sheet` | `#FAF8F3` | Выдвижной лист (`Drawer`), инпуты и дропзоны (`Workspace`), баннер, карточки, паспорт реликвии и паспарту (`Sealing`) |
| Вложенная поверхность | `cotton-inset` / `light-surface-container` | `#ECE7DA` | Активный пункт в боковом меню (`Workspace`), подложка фото, цвет выделения текста |
| Бумажная вуаль | `bg-cotton/70` | `rgba(244, 241, 232, 0.70)` | Полупрозрачное приглушение фона при открытом выдвижном листе (`Drawer`) |

### Атмосфера и текстура бумаги
- **Солнечный луч (верхний правый угол):**
  `linear-gradient(132deg, rgba(244, 241, 232, 0) 36%, rgba(238, 204, 138, 0.14) 68%, rgba(236, 198, 128, 0.24) 100%)` (в рабочих экранах `0.12` / `0.20`) + `radial-gradient(ellipse 68% 58% at 88% 10%, rgba(236, 198, 128, 0.22) 0%, rgba(244, 241, 232, 0) 68%)`.
- **Зерно бумаги:** `radial-gradient(rgba(30, 29, 27, 0.028) 1px, transparent 0)` (шаг `24px`) и `radial-gradient(rgba(107, 101, 93, 0.022) 1px, transparent 0)` (шаг `18px`).
- **Тень листвы:** заливка `#6B655D`, `opacity: 0.085` (в `Workspace` / `Sealing` — `0.075`), `filter: blur(10px)`.

### Текст и чернила
| Роль | Токен | Значение | Использование |
| :--- | :--- | :--- | :--- |
| Основные чернила | `ink` / `light-on-surface` | `#1E1D1B` | Заголовки, основной текст, фон первичных кнопок |
| Текст на тёмной кнопке | `light-on-primary` | `#F4F1E8` | Лейблы первичных кнопок-пилюль |
| Приглушённый камень | `stone` / `light-on-surface-variant` | `#6B655D` | Даты, метаданные, подписи, вторичный текст, неактивные ссылки |

### Акценты, границы и состояния
| Роль | Токен | Значение | Использование |
| :--- | :--- | :--- | :--- |
| Шалфейно-бронзовый | `sage` / `light-primary` | `#6E7462` | Кольцо фокуса (`focus-visible:ring-sage`), прогресс аудио, активная рамка поля и чекбокса |
| Тёплый янтарь | `amber-glow` | `#C47A3B` | Янтарное заполнение лепестков от центра наружу в «Hold to Remember», точка статуса запечатывания, активная радиокнопка |
| Янтарное свечение | `herbarium-warmth-glow` | `rgba(196, 122, 59, 0.26)` → `0.08` → `0` | Мягкая радиальная аура тёплой бумаги, расцветающая за цветком «Hold to Remember» |
| Янтарный текст | `amber-text` | `#9A5B25` | Надзаголовок паспорта `FAMILY RELIC PASSPORT · A4 PRINT EDITION` |
| Контур цветка kamon | `amber-stroke` | `#8E6C48` | Тонкий контур 5-лепесткового цветка (`#D69650` внутри с opacity `0.78`) |
| Базовая граница | `hairline` / `light-outline` | `#DCD6C8` | Разделители `1px`, рамки вторичных кнопок и паспарту |
| Граница архивного листа | `archival-rule` | `#E2DDD2` | Левая граница `Drawer` (`1px`), границы карточек и полей на `#FAF8F3` |

---

## 3. Типографика (Typography)

### Гарнитуры
- **`font-display` / `font-headline`:** `'Newsreader', 'Cormorant Garamond', 'Lora', serif` (`400`, normal & italic) — имена, заголовки, логотип `Quiet Monument`, проза историй. **Кириллический фолбэк:** `Newsreader` не содержит кириллических глифов, поэтому для пользовательского контента на кириллице обязательно подключать `Cormorant Garamond` (или `Lora`) с сабсетом `cyrillic`.
- **`font-body`:** `Inter, sans-serif` (`400`, `500`) — интерфейсные подписи, описания, ссылки навигации, поля форм.
- **`font-label`:** `JetBrains Mono, monospace` (`400`, `500`) — даты, архивные коды (`ARCHIVE NO. 001`), подписи кнопок, `tabular-nums`.

### Иерархия и размеры
| Уровень | Гарнитура | Размер / Интерлиньяж | Трекинг | Насыщенность | Где применяется |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `display-lg` | `Newsreader` | `42px / 48px` | `-0.02em` | `400` | Имя на обложке, главный заголовок `Entry Cover` и `Sealing` |
| `display-lg-mobile` | `Newsreader` | `34px / 40px` | `-0.015em` | `400` | Заголовки в `Drawer`, `Workspace` и на малых экранах (`sm:text-display-lg`) |
| `wordmark-serif` | `Newsreader` | `22px / 28px` | `-0.015em` | `400` | Словесный знак `Quiet Monument` в шапке `Entry Cover` |
| `editorial-prose` | `Newsreader` | `18px / 1.7` | `0` | `400` | Текст глав и сертификата в `Drawer` |
| `body-lg` | `Inter` / `Newsreader` | `18px / 28px` | `-0.005em` | `400` | Эпитафия, подзаголовок `Entry Cover`, сводка `Sealing`, поле `Full Name` |
| `body-md` | `Inter` | `15px / 22px` | `0px` | `400` | Основной интерфейсный текст, навигация, опции, описания |
| `label-lg` | `JetBrains Mono` | `13px / 18px` | `0.02em` | `400` | Текст кнопок-пилюль, `Voice note · 0:34`, `Hold to Remember`, `Recovery Key` |
| `label-sm` | `JetBrains Mono` | `11px / 16px` | `0.14em` | `500` | Метаданные, даты, `ARCHIVE NO. 001`, верхнерегистровые лейблы полей |

**Выравнивание:** `text-balance` для заголовков, `text-pretty` для абзацев, `tabular-nums` для дат, номеров и таймера.

---

## 4. Геометрия, сетка и адаптивность (Geometry & Layout)

### Скругления и тени
- **`rounded-sm` (`2px`):** карточки `#FAF8F3`, инпуты, дропзоны, паспарту портрета, активные пункты меню.
- **`rounded-full` (`9999px`):** все кнопки-пилюли, кнопка воспроизведения, радиокнопки.
- **Тени:**
  - `sunlit-print-shadow`: `0 18px 40px rgba(30, 29, 27, 0.07), 0 2px 6px rgba(30, 29, 27, 0.04)` (паспарту портрета).
  - `drawer-sheet`: `-20px 0 48px rgba(30, 29, 27, 0.07)` (выдвижной лист).
  - `passport-card`: `0 6px 24px rgba(30, 29, 27, 0.05)` (превью паспорта реликвии).
  - `portrait-mat`: `0 2px 10px rgba(30, 29, 27, 0.06)` (миниатюра портрета в `Sealing`).

### Шаги отступов (`spacing`)
`gutter-xs` (`4px`), `gutter-sm` (`8px`), `gutter-md` (`16px`), `gutter-lg` (`24px`), `gutter-xl` (`32px`), `gutter-2xl` (`48px`).

### Композиция и адаптивные состояния
- **Monument Cover (`max-w-5xl` / `1024px`):** `h-[100dvh] overflow-hidden` (строго один экран без вертикального скролла на desktop, tablet и mobile), асимметричный спред `grid-cols-1 md:grid-cols-12` (`col-span-6` портрет в паспарту + `col-span-6` эдиториал-колонка).
- **Stories Drawer (`max-width: 540px`):** справа выдвижной лист `#FAF8F3` с левой границей `1px solid #E2DDD2`; на `md+` слева остаётся приглушённый портрет под вуалью `bg-cotton/70`, на узких экранах лист занимает всю ширину.
- **Entry Cover (`max-width: 820px`):** центрированный hero и нижний 3-колоночный блок принципов `grid-cols-1 md:grid-cols-3 md:divide-x`.
- **Keeper Workspace (`max-width: 1140px`):** `flex-col md:flex-row`, левый рельс `250px` + форма `max-w-2xl` (`640px`).
- **Sealing & Ownership Deed (`max-width: 680px`):** спокойный одноколоночный поток от баннера до паспорта реликвии.

---

## 5. Ключевые UI-компоненты (Components)
1. **Кнопки:**
   - *Primary Pill:* `bg-light-on-surface text-light-on-primary rounded-full px-gutter-lg py-gutter-sm`, шрифт `label-lg`.
   - *Secondary Outlined Pill:* `border border-light-outline hover:border-light-on-surface-variant rounded-full px-gutter-md py-gutter-xs` (или `px-gutter-lg py-gutter-sm`).
   - *Quiet Text Action:* текстовые ссылки без рамки (`Save Draft Locally`, `Close ×`, `Sign in as Keeper`, `Back to Workspace`).
2. **Навигация:**
   - Нижняя текстовая строка с разделителем `·` (`Stories · Photos · Links · Ownership Deed`; пустые опциональные разделы скрываются автоматически).
   - Верхние вкладки выдвижного листа (`Drawer`) с подчёркиванием активного пункта (`underline underline-offset-4`).
   - Верхний бар с хлебными крошками и левый рельс секций (`250px`) в `Workspace`.
3. **Карточки и медиаблоки:**
   - *Портрет в паспарту:* `bg-cotton p-gutter-md border border-light-outline sunlit-print-shadow`, соотношение `4:5`, `object-cover object-top` (без искусственного зума, чтобы не обрезать головы на реальных семейных фотографиях).
   - *Архивные карточки (`#FAF8F3`, граница `#E2DDD2`):* баннер, сводка памятника, карточка A4 «Family Relic Passport (PDF)» с QR-кодом и `Recovery Key`, блок `Family Pass Link`.
   - *Дропзоны файлов (`Workspace`):* `Main Portrait` со сплошной рамкой и миниатюрой, `Voice Note` с пунктирной рамкой `border-dashed`.
   - *Мини-аудиоплеер:* круглая кнопка `36px` (`play_arrow`/`pause`), `Voice note · 0:34`, полоса прогресса `1px` цвета `light-primary`.
4. **Интерактивные элементы:**
   - *Ритуал «Hold to Remember» (`RemembranceRitual.tsx`):* минималистичный бесстебельный 5-лепестковый SVG-цветок kamon (`~38–44px`, без механического внешнего кольца/дуги прогресса). При удержании в течение `3000ms` (pointer events) лепестки плавно заполняются тёплым янтарно-золотым светом (`#C47A3B` / `#D69650`) от центра наружу, пока за цветком расцветает мягкая аура тёплой бумаги (`herbarium-warmth-glow`). По завершении: лёгкий haptic feedback (если поддерживается), сохранение состояния в `localStorage` на 24 часа и подпись `"Warmth rests here today"`. Компонент строго изолирован от смарт-контракта и `manifest.json`.
   - *Поля форм и чекбокс:* фон `#FAF8F3`, рамка `#E2DDD2`, фокус `ring-sage`.
   - *Радио-карточки конфиденциальности (`Sealing`):* `Private Family Pass` (активный режим в V0.1) с янтарной точкой `#C47A3B`; `Open Cover, Private Drawers` отображается как `disabled` / `Coming in V0.2`.
   - *Поле копирования ссылки:* `readonly` инпут + кнопка `Copy Link for Family Chat`.

---

## 6. Правила применения (Do's and Don'ts)
- **Do:** сохраняйте единый фон `#F4F1E8` с мягким солнечным лучом, используйте `#FAF8F3` и `#E2DDD2` для рабочих листов и карточек, соблюдайте шрифтовую триаду `'Newsreader'` (с кириллическим фолбэком `'Cormorant Garamond'` / `'Lora'`) + `Inter` + `JetBrains Mono`, держите все системные лейблы интерфейса строго на английском языке при полной поддержке латиницы и кириллицы в пользовательском контенте.
- **Don't:** не добавляйте чёрные траурные рамки, тёмный гранит, тёмную тему, неон, верхние навбары на Guest view, крипто-терминологию (`NFT`, `gas`, `mint`, `wallet`, `blockchain`, `hash`, `token`, `seed phrase` — за исключением секции технической верификации в drawer `Ownership Deed` и печатного PDF-паспорта), лайки, счётчики просмотров, SaaS-виджеты или декоративные градиенты вне солнечного луча.
