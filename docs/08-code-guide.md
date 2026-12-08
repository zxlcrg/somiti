# ৮. কোডের গঠন ও কাজের নিয়ম (ডেভেলপারদের জন্য)

## ফোল্ডারের গঠন

```
somiti/
├── docs/                  এই গাইডগুলো (বাংলা)
├── README.md              প্রতিটি ফিচারের প্রযুক্তিগত ব্যাখ্যা (ইংরেজি)
├── src/
│   ├── app/               স্ক্রিন (Next.js App Router): প্রতিটি ফোল্ডার একটি URL
│   │   ├── sign-in/       /sign-in  লগইন
│   │   ├── dashboard/     /dashboard
│   │   ├── members/       /members  সদস্য, নমিনি, শেয়ার, ছাড়া, মৃত্যু, ইমপোর্ট
│   │   ├── savings/       /savings  সঞ্চয়
│   │   ├── loans/         /loans    ঋণ, পণ্য, বকেয়া, ইমপোর্ট
│   │   ├── vouchers/ cash-book/ trial-balance/ day-end/ corrections/   হিসাব
│   │   ├── balance-sheet/ income-statement/ reports/                   রিপোর্ট
│   │   ├── collection-sheet/   মাঠকর্মীর কালেকশন শিট
│   │   ├── settings/      /settings  সমিতি ও স্টাফ (অ্যাডমিন)
│   │   └── *.css          প্রতিটি অংশের স্টাইল
│   ├── modules/           ব্যবসার নিয়ম (স্ক্রিন থেকে আলাদা), প্রতিটি অংশের index.ts দিয়ে বাইরে দেখায়
│   │   ├── ledger/        জার্নাল পোস্ট, উল্টো এন্ট্রি, অর্থবছর, ট্রায়াল ব্যালান্স, হিসাবের তালিকা (chart)
│   │   ├── members/ savings/ loans/ corrections/ dayend/ opening/ reports/ dashboard/ sheet/
│   │   ├── tenancy/       নতুন সমিতি তৈরি, সেটিংস, স্টাফ
│   │   ├── auth/          লগইন কোড ও সেশন
│   │   ├── messages/      সদস্যদের SMS (outbox)
│   │   └── audit/         অডিট লগ
│   ├── db/
│   │   ├── schema/        টেবিলের গঠন (Drizzle)
│   │   ├── client.ts      ডাটাবেস সংযোগ ও withTenant()
│   │   └── migrate.ts     মাইগ্রেশন চালায়
│   ├── lib/               টাকা, তারিখ, বাংলা সংখ্যা, ফোন নম্বর, ফরম্যাট
│   └── i18n/              ভাষা সেটআপ
├── messages/              en.json, bn.json: স্ক্রিনের সব লেখা
├── drizzle/               মাইগ্রেশন SQL (trigger, RLS, GRANT সহ)
├── scripts/               seed-dev.ts (ডেমো ডাটা), check-i18n.ts
├── tests/                 Vitest টেস্ট
├── docker/postgres/       ডেভ ডাটাবেসের প্রথম সেটআপ (init.sql)
├── docker-compose.yml     ডেভেলপমেন্টের জন্য (সার্ভারে নয়)
├── Dockerfile             অ্যাপের image
├── deploy/                সার্ভার (PR #38)
└── .github/workflows/     CI
```

## একটি কাজ কীভাবে চলে (উদাহরণ: সঞ্চয় জমা)

1. স্ক্রিন (`src/app/savings/...`) ফর্ম দেখায়; জমা দিলে একটি **server action** (`actions.ts`) চলে।
2. action লগইন করা ইউজার আর রোল দেখে, তারপর `src/modules/savings/`-এর ফাংশন ডাকে।
3. মডিউল `withTenant(db, tenantId, ...)` এর ভেতরে কাজ করে: এক ট্রানজেকশন, সমিতি ঠিক করা, RLS চালু।
4. টাকার অংশ সবসময় `src/modules/ledger`-এর `postEntry` দিয়ে পোস্ট হয়; ডাটাবেসের trigger আবার নিয়ম যাচাই করে।
5. অডিট লগ আর SMS outbox-এ সারি একই ট্রানজেকশনে লেখা হয়; commit-এর পর SMS পাঠানো হয় (`src/app/sms.ts`)।

## নিয়মগুলো (না মানলে lint, টেস্ট বা ডাটাবেস আটকে দেবে)

- **ডাটাবেস শুধু `withTenant()` দিয়ে।** `pg` সরাসরি import করা ESLint-এ নিষেধ।
- **জার্নাল টেবিলে লেখা শুধু `src/modules/ledger` থেকে।**
- **টাকা পয়সায়, `bigint`-এ।** কখনো `number` বা দশমিকে নয়। ইনপুট পার্স করতে `parseTaka`, ভাগ/শতাংশে `mulDivRound` (`src/lib/money.ts`)।
- **স্ক্রিনের প্রতিটি লেখা `messages/en.json` আর `messages/bn.json` দুটোতেই।** কোডে সরাসরি লেখা নয়। `pnpm check:i18n` মেলায়।
- **সমিতির ডাটায় নাম দুই ভাষায়:** `name_en`, `name_bn`।
- **কিছু মোছা হয় না।** ভুল হলে উল্টো এন্ট্রি বা স্ট্যাটাস বদল; ইতিহাস থাকে।
- **টাকার বড় সিদ্ধান্তে দুইজন:** একজন অনুরোধ, আরেকজন অনুমোদন।
- **একই ফর্ম দুবার জমা দিলেও একবার পোস্ট:** ফর্মে idempotency key।
- নতুন টেবিলে RLS আর GRANT ([গাইড ৪](04-database.md))।

## নতুন ফিচার যোগ করার ধাপ

1. `main` থেকে নতুন ব্রাঞ্চ।
2. দরকার হলে `src/db/schema/`-এ টেবিল → `pnpm db:generate`; trigger/RLS-এর জন্য `--custom` মাইগ্রেশন।
3. নিয়মগুলো `src/modules/<অংশ>/`-এ, `index.ts` থেকে export।
4. স্ক্রিন `src/app/<অংশ>/`-এ; লেখা দুই ভাষার messages ফাইলে।
5. টেস্ট `tests/`-এ, বিশেষ করে নিয়ম ভাঙার চেষ্টা করে এমন টেস্ট।
6. মূল `README.md`-এ ফিচারের প্রযুক্তিগত বিবরণ; সেটআপ, `.env` বা কমান্ড বদলালে `docs/`-ও।
7. সব চেক সবুজ ([গাইড ৫](05-testing.md)), তারপর PR।

## দলের কাজের নিয়ম (এই প্রজেক্টে)

- প্রতিটি কাজ একজন ডেভেলপার রোল (Backend, Frontend বা DBA) করে; আলাদা একজন QA ৫-এর মধ্যে নম্বর দেয়। **৪ বা বেশি হলে পাস**, কম হলে একই ডেভেলপার আবার ঠিক করে, যতক্ষণ না ৪ হয়। ব্যবহারকারীর স্ক্রিন থাকলে UI/UX টেস্টার (ক্যাশিয়ার, মাঠকর্মী, সম্পাদক হিসেবে, ফোনে, দুই ভাষায়) একইভাবে নম্বর দেয়।
- QA-পাস কাজের PR খোলা হয়, কিন্তু **মার্জ হয় শুধু leon "good to go" বলার পর।**
- কোড, কমিট আর PR ইংরেজিতে; leon-এর সাথে কথা বাংলায়।

## আরও পড়ুন

- মূল `README.md`: প্রতিটি ফিচারের নিয়ম ও কোথায় কোড।
- "Somiti Architecture Review" (Claude Docs-এ; লিংক leon-এর কাছে): পুরো নকশা ও ভবিষ্যৎ পরিকল্পনা।
- `src/modules/ledger/default-chart.ts`: হিসাবের তালিকা (chart of accounts), বাংলা নামসহ।

সূচিতে ফিরুন: [docs/README.md](README.md)
