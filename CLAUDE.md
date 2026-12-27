# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

YouTube Notebook: A Next.js 16 application for managing video collections with timestamped notes. Users authenticate via Google OAuth, create video collections, and attach time-stamped rich-text notes to videos.

## Commands

```bash
npm run dev          # Start dev server (localhost:3000)
npm run build        # Build for production
npm start            # Start production server
npm run lint         # Run ESLint
npm test             # Run Vitest unit tests once
npm run test:watch   # Run Vitest in watch mode
npm run seed         # Seed database (npx prisma db seed)
npm run clean:demo   # Delete expired anonymous demo accounts (isAnonymous users older than 45 min)
npx prisma studio    # Open Prisma Studio (GUI for database)
npx prisma migrate dev --name <name>  # Create migration
npx prisma db push   # Apply schema changes (dev only)
```

Unit tests use Vitest with jsdom and Testing Library. They live in `__tests__` directories and target pure modules and client components; Vitest does not support async Server Components.

## Important Notes

### Next.js 16 Breaking Changes
See `node_modules/next/dist/docs/` — this version has breaking changes in APIs, conventions, and file structure. Always consult the bundled Next.js docs before implementing features that touch the framework (routing, server components, middleware, etc.).

### React 19 & Compiler
- **React Compiler**: Enabled in `next.config.ts` (Babel plugin)
- **React 19**: Uses new hooks; check React docs for deprecated patterns from earlier versions

## Core Architecture

### Authentication (better-auth)
- **Setup**: `lib/auth.ts` configures BetterAuth with PostgreSQL + Prisma adapter
- **Google OAuth**: Requires `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`
- **API Handler**: `src/app/api/[...all]/route.ts` routes all auth requests via `toNextJsHandler(auth.handler)`
- **Type**: Export `Session` type from auth config for type-safe session access
- **Client**: `lib/auth-client.ts` provides client-side auth utilities
- **Server-side checks**: `lib/requireSession.ts` validates session and redirects to sign-in if missing

### Database (PostgreSQL + Prisma)
- **Schema**: `prisma/schema.prisma` — User, Video, Note, Collection models plus BetterAuth tables
- **Key Relationships**:
  - User → many Videos, Collections, Notes (soft relationships)
  - Video → many Notes (hard delete cascade)
  - Collection ↔ Video (many-to-many implicit in schema)
  - Note: tied to User and Video; has `startTime`, `endTime`, `color`, JSON `content` (Tiptap), and flattened `contentText` (plain text mirror of `content`, search-only)
- **Indexes**: Optimized for user_id and user_id+createdAt lookups on Video/Collection/Note; `Note.contentText` has a `pg_trgm` GIN index (`Note_contentText_trgm_idx`) for fuzzy search — requires the `pg_trgm` Postgres extension (see migration `20260717204814_add_pgextension`)
- **Prisma Client**: Output to `generated/prisma` (generated location)

### Data Access Layer
- **Database utility**: `lib/prisma.ts` exports singleton PrismaClient
- **Video queries** (`lib/dbTableAction/videoTableAction.ts`):
  - `getVideoById(userId, videoId)` — Single video with collections (cached); returns `VideoDetailPageProp`
  - `getVideoCardsWithSearchParam(userId, page, pageSize, query, collection)` — Paginated search with title matching and collection filter
  - `getVideoNumWithSearchParam(userId, query, collection)` — Total count for pagination
  - `getAllUniqueVideoTitles(userId)` — All distinct video titles for a user (cached); used to build the search bar's autocomplete index
  - `getExistingVideo(userId, youtubeVidID)` — Check if video already added
  - `upsertYouTubeVideo(userId, youtubeVidID, title, collectionIds, isDemo?)` — Add/update video with collection associations; `isDemo` skips `revalidatePath("/videos")` (used from the demo page's server-component render)
  - `updateVideoPlayedTime(videoId, userId, playedTime)` — Persist playback position in seconds
  - `deleteVideo(videoId, userId)` — Delete video and cascade-delete its notes; revalidates `/videos`
- **Collection queries** (`lib/dbTableAction/collectionTableActions.ts`):
  - `getUserCollectionInfos(userId)` — All collections as `{label, value, createdAt, updatedAt, videoNum}` (`label`/`value` for react-select; the rest for `CollectionGrid`'s client-side sorting)
  - `getUserCollectionByName(userId, collectionName)` — Lookup by composite unique key
  - `createCollection({userId, collectionName})` — Create; handles P2002 unique violation
  - `updateCollection({collectionId, collectionName})` — Rename collection
  - `deleteCollectionById(collectionId, userId)` — Delete collection
- **Note queries** (`lib/dbTableAction/noteTableAction.ts`):
  - `getNoteById(userId, noteId)` — Single note (cached); used by the single-note PDF export route
  - `getNotesByVideo(userId, videoId)` — All notes for a video (cached, sorted by startTime then createdAt)
  - `getNoteCountsByVideoIds(userId, videoIds)` — Batched note counts for a page of videos (one `groupBy` query, avoids N+1); returns `{videoId: count}`
  - `getNoteCountByUser(userId)` — Total note count for user
  - `getNotesWithSearchParam(userId, page, pageSize, query, collection, color)` — Cross-video note search; raw SQL (`Prisma.sql`) combining `ILIKE` substring + `pg_trgm` `similarity()` fuzzy match on `contentText`, collection filter (via `_CollectionToVideo` join table), and color filter; ranks by similarity when `query` is set, else by video title/startTime
  - `getNoteCountWithSearchParams(userId, query, collection, color)` — Total count for the above, same WHERE fragment (`buildSearchWhereFragment`)
  - `createNote(NoteCreation)` — Create new note; derives `contentText` from `content` via `tiptapToText`
  - `updateNote(NoteUpdate)` — Update existing note; re-derives `contentText`
  - `deleteNote(userId, noteId)` — Delete note
- **User queries** (`lib/dbTableAction/userTableAction.ts`):
  - `purgeUser(userId)` — Dangerous: permanently deletes a user and all owned data via Prisma cascade deletes; used by the settings page's self-service account deletion
  - `cleanDemoAccounts()` — Dangerous: deletes anonymous demo accounts (and cascaded data) older than 45 minutes; invoked via `npm run clean:demo` or the Vercel Cron route (`src/app/api/cron/clean-demo-accounts/route.ts`)
- **Session access**:
  - Server-side: `lib/requireSession.ts` validates session and throws redirect if missing
  - Client-side: `lib/auth-client.ts` provides auth utilities (signIn, signOut, etc.)

### Frontend Pages
- `src/app/page.tsx` — Home/landing with sign-in form
- `src/app/dashboard/page.tsx` — Main dashboard (protected)
- `src/app/videos/page.tsx` — Video list with search and pagination (protected)
- `src/app/videos/[id]/page.tsx` — Video player and notes view (protected)
- `src/app/notes/page.tsx` — Cross-video note search page: query + collection/color filters, results grouped by video into accordions (protected)
- `src/app/collection/page.tsx` — Collections management with grid layout (protected)
- `src/app/setting/page.tsx` — User settings (protected)
- `src/app/(auth)/sign-in/page.tsx` — Sign-in form component
- `src/app/layout.tsx` — Root layout with Tailwind + Geist font

### Shared Components (`src/_components/`)
- `sidebar.tsx` — Navigation sidebar with collapse/expand, theme toggle (light: retro, dark: business via DaisyUI)
- `ModalSkeleton.tsx` — Reusable modal wrapper using HTML `<dialog>` element
- `pagination.tsx` — Pagination controls
- `SignOutButton.tsx` — Sign-out action button
- `NetworkStatusProvider.tsx` — Global internet-status provider mounted in the root layout; wraps `is-online` checks, exposes `useNetworkStatus()`, and owns the offline/back-online toast
- `src/app/themeProvider.tsx` — `ThemeProviders` wrapper using `next-themes`; sets `data-theme` attribute (light: "retro", dark: "business"); prevents theme flash on load

### Rich Text Editor (`src/_components/RichTextEditor/`)
Full Tiptap-based editor suite. Note content is stored as Tiptap JSON, not plain text.
- `TextEditor.tsx` — Main editor component; accepts/emits content as JSON
- `MenuBar.tsx` — Formatting toolbar: bold, italic, headings, colors, alignment, lists, undo/redo
- `TiptapExtension.ts` — Tiptap extension configuration
- `styles.scss` — Editor-specific styles (Sass)

### Video Components (`src/app/videos/_components/`)
- `VideoCard.tsx` — Video list item display
- `VideoSearchBar.tsx` — Title search/autocomplete built on `react-select/creatable`; select an existing title or type a new query via the "Search for..." create option, pushes `/videos?query=...` on selection
- `AddVideoButton.tsx` — Modal trigger + context for multi-stage video add form
- `AddVideoForm.tsx` — Two-stage form: (1) YouTube URL validation, (2) Title & collections
- `EditVideoForm.tsx` — Video edit form (title/collections), opened from `VideoCard.tsx`
- `CollectionBadgeList.tsx` — Filterable collection badges; links filter video list by collection
- `EditableNoteForm.tsx` — Form for creating/editing notes: time range, color picker, rich text (Tiptap)
- `NoteCard.tsx` — Individual note display: timestamp seeking, rendered rich text, edit/delete actions

### Video Detail Components (`src/app/videos/[id]/_components/`)
- `VideoDetailView.tsx` — Top-level orchestrator; wires VideoPlayer + NoteContainer + CollectionBadgeList; owns throttled playback time sync (750ms)
- `VideoPlayer.tsx` — ReactPlayer wrapper; saves playback position via `updateVideoPlayedTime`; throttle (30s heartbeat) + debounce (3s on pause/seek/end); resumes from `lastPlayedTime` on mount, or from the `?startAt=<seconds>` URL search param if present (takes precedence, e.g. when navigating in from a note's timestamp badge); uses lodash
- `NoteContainer.tsx` — Manages notes display; sticky header with collapsible add form; sorts by `startTime` then `createdAt`; handles CRUD via child callbacks; receives `playerRef` to capture current time

### Note Search Components (`src/app/notes/_components/`)
- `NoteSearchBar.tsx` — Query input + collection/color multi-select filters (react-select); reads/writes `query`/`collection`/`color` URL search params, pushes new URL on submit
- `NoteListItem.tsx` — Read-only note card for search results: rendered rich text, timestamp badges that navigate to `/videos/[id]?startAt=<seconds>`

### Collection Components (`src/app/collection/_components/`)
- `CollectionContextProvider.tsx` — Context provider for collection userId
- `AddCollectionButton.tsx` — Modal trigger for new collection
- `CollectionCard.tsx` — Collection card UI
- `CollectionForm.tsx` — Collection creation/edit form

### Modal & Context Patterns
**Modal System**: `ModalSkeleton` wraps `<dialog>` and manages `isOpen`/`onClose` props. Used for add video, add collection.

**AddVideoButton Pattern**:
- Manages modal state (`modalOpen`, `showDetailForm`) and form data via refs (YouTube ID, existing video check, fetched title, collection options)
- Provides context (`AddVideoButtonContext`) to child `AddVideoForm`
- Resets state on modal close

**CollectionContextProvider**:
- Simple context wrapping userId for child components (`AddCollectionButton`, forms)
- Wraps entire collection page to share userId

### PDF Export (Puppeteer)
- **API routes** (both authenticated via `requireSession()`, scoped by `userId`):
  - `src/app/api/notes/[noteId]/pdf/route.ts` — Single-note PDF (`GET`)
  - `src/app/api/notes/video/[videoId]/pdf/route.ts` — All notes for a video, one PDF (`GET`)
- **`lib/puppeteerBrowser.ts`**:
  - `getBrowser()` — Returns a shared warm `Browser` instance, cached on `globalThis` (survives dev Fast Refresh); caches the launch `Promise` itself so concurrent callers await one in-flight launch instead of racing separate launch calls; auto-clears the cache on `disconnected` so a crashed browser relaunches on next request
  - Launch target branches on `process.env.VERCEL`: on Vercel, launches `puppeteer-core` with `@sparticuz/chromium-min` (remote pack tar, see `CHROMIUM_PACK_URL`) against Amazon Linux (no Windows/macOS build available); locally, launches full `puppeteer`'s own downloaded Chromium
  - `printNotesToPDF(notes, videoTitle?)` — Renders Tiptap JSON content to HTML (`@tiptap/static-renderer`), disables JS on the page (`setJavaScriptEnabled(false)`), and returns a PDF buffer
  - **Non-Latin font support**: `@sparticuz/chromium-min` only bundles Open Sans and points fontconfig at `FONTCONFIG_PATH` (`/tmp/fonts`). Noto Sans fonts for other scripts (Arabic, CJK, Devanagari, etc.) live in the repo's `fonts/` directory, are bundled into the Vercel function via `outputFileTracingIncludes` in `next.config.ts`, and are copied into `FONTCONFIG_PATH` by `installCustomFonts()` after `chromium.executablePath()` extracts its own fonts there but before the browser launches — otherwise non-Latin glyphs render as tofu boxes in exported PDFs
- **`utils/escapeHtml.ts`**: Escapes user-controlled strings (e.g. video title) before interpolating into the raw HTML string passed to `page.setContent()` — prevents stored XSS/SSRF via injected markup in the PDF render path

### Rate Limiting (`utils/ratelimiter.ts`)
Upstash Redis (`@upstash/ratelimit`), keyed per-`userId` (except where noted), each surface isolated by its own prefixed `Ratelimit` instance:
- `pdfExportRatelimit` — 5 req/10s, prefix `ratelimit:pdfExport`; checked in both PDF export routes before the Puppeteer render
- `youtubeRatelimit` — 10 req/60s, prefix `ratelimit:youtube`; checked in `utils/youtubeFetchTitleServerSide.ts` before calling the YouTube Data API
- `noteWriteRateLimit` — 30 req/60s, prefix `ratelimit:note-write`; checked in `createNote()`/`updateNote()` (`lib/dbTableAction/noteTableAction.ts`) before the DB write
- `videoWriteRateLimit` — 10 req/60s, prefix `ratelimit:video-write`; checked in `upsertYouTubeVideo()` (`lib/dbTableAction/videoTableAction.ts`, backs both add-video and edit-video) before the DB write
- `collectionWriteRateLimit` — 20 req/60s, prefix `ratelimit:collection-write`; checked before collection create/update
- `demoAccessRateLimit` — 15 req/60s, prefix `ratelimit:demo`; keyed on the `ytb_demo_visitor_id` cookie, checked in `src/app/demo/page.tsx` before seeding a new demo session
- `anonymousSignInRateLimit` — 5 req/60s, prefix `ratelimit:anon-signin`; keyed on IP (not userId, since anonymous sign-in mints a fresh userId every call)

All fail closed — a rejected `.limit(key)` call returns `null`/`429` from the calling function/route rather than proceeding.

### Demo Mode (`src/app/demo/`)
Unauthenticated, instant "live demo" — no sign-in required, backed by better-auth's anonymous plugin.
- **`middleware.ts`**: matches only `/demo`; mints an httpOnly `ytb_demo_visitor_id` cookie (30-day expiry) on first visit, used purely as a rate-limit key
- **`src/app/demo/page.tsx`**: server component — checks `demoAccessRateLimit` against the visitor cookie, then calls `authClient.signIn.anonymous()` to create a throwaway `User` (`isAnonymous: true`), seeds it with one demo video + note (`_data/demoData.ts`, `DEMO_ALLOWED_ADD_NEW_NOTE = 3`), and renders the normal `VideoDetailView`
- **Restrictions applied to anonymous users**:
  - `createNote()` (`lib/dbTableAction/noteTableAction.ts`) looks up `user.isAnonymous` and blocks note creation once the demo user's total note count reaches `1 + DEMO_ALLOWED_ADD_NEW_NOTE`
  - Both PDF export routes 403 immediately when `session.user.isAnonymous` is true (`"PDF Export Is Not Available In The Demo"`)
  - `VideoDetailView.tsx` derives `isDemoRoute` from `usePathname().startsWith("/demo")` (not a custom hook) and disables the "Export All Notes" button on that route
  - `upsertYouTubeVideo(..., isDemo)` takes a trailing `isDemo` flag to skip `revalidatePath("/videos")` when called from the demo page's server-component render (`revalidatePath` isn't valid there)
- **Cleanup**: `cleanDemoAccounts()` (`lib/dbTableAction/userTableAction.ts`) hard-deletes any `User` with `isAnonymous: true` older than 45 minutes; run manually via `npm run clean:demo`, or scheduled via the Vercel Cron job (`vercel.json` → `src/app/api/cron/clean-demo-accounts/route.ts`, guarded by a `CRON_SECRET` bearer-token check)

### Database Migrations
- Development: Use `npx prisma db push` or `npm run seed`
- Schema changes: Always update `prisma/schema.prisma` first
- Migration files are auto-generated by Prisma when using `prisma migrate dev`

### Styling & UI
- **Tailwind CSS v4** (via `@tailwindcss/postcss`)
- **DaisyUI**: Tailwind component library for buttons, cards, modals, etc.
- **Font**: Geist (auto-optimized via `next/font`)
- **Theme System**: `next-themes` via `ThemeProviders` (`src/app/themeProvider.tsx`); `data-theme` attribute on `<html>` (light: "retro", dark: "business"); prevents flash on load
- **Sass**: Used for rich text editor styles (`styles.scss`)
- React Compiler enabled in `next.config.ts`

### Utilities & Helpers
- **YouTube utilities** (`utils/youtube.ts`):
  - `getYoutubeId(url)` — Extract video ID from YouTube URL
  - `YOUTUBE_URL_REGEX` — Regex pattern for URL validation in forms
- **YouTube server fetch** (`utils/youtubeFetchTitleServerSide.ts`):
  - `fetchYouTubeTitle(videoId, apiKey)` — Server-side fetch of video title from YouTube API v3 (cached)
- **Timestamp formatting** (`utils/formatTimeStamp.ts`):
  - `formatTimeStamp(seconds)` — Format seconds to MM:SS or H:MM:SS
  - `getH()`, `getM()`, `getS()` — Extract hours/minutes/seconds from a duration
- **Note colors** (`utils/noteColors.ts`):
  - `NOTE_COLORS` — Predefined color palette for notes (gray, blue, green, yellow, red)
- **Note content flattening** (`utils/tiptapToText.ts`):
  - `tiptapToText(doc)` — Flattens Tiptap JSON to plain text (whitespace-joined, collapsed) for storage in `Note.contentText`, which powers note search
- **Connectivity monitor** (`utils/connectivityMonitor.ts`): `ConnectivityMonitor` — React/browser-independent state machine and timer scheduler for internet checks; used by `NetworkStatusProvider`
- **React Hook Form**: Used for form management (register, Controller, watch, handleSubmit)
- **React Select**: Multi-select dropdown (collection selection in AddVideoForm)
- **Lodash**: throttle/debounce for video playback, scroll, and search input
- **Fuse.js**: Fuzzy search against note text for `NoteContainer`'s in-page note filter
- **react-hot-toast**: Toast notifications
- **@tanstack/react-virtual**: Virtualized list rendering
