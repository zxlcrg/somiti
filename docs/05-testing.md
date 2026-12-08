# ৫. টেস্ট, চেক ও CI

কোড বদলানোর পর PR খোলার আগে এই চেকগুলো চালান। GitHub-এ প্রতিটি PR-এ এগুলো নিজে থেকেই চলে (CI), আর সবুজ না হলে মার্জ করা হয় না।

## চেকগুলো

| কমান্ড | কী দেখে | সময় (মোটামুটি) |
| --- | --- | --- |
| `pnpm lint` | কোডের নিয়ম (ESLint)। যেমন: `pg` সরাসরি import নিষেধ, `src/modules/ledger`-এর বাইরে থেকে জার্নাল টেবিলে লেখা নিষেধ | ৩০ সেকেন্ড |
| `pnpm typecheck` | TypeScript টাইপের ভুল | ৩০ সেকেন্ড |
| `pnpm check:i18n` | `messages/en.json` আর `messages/bn.json`-এ একই key আছে কি না | ২ সেকেন্ড |
| `pnpm test` | সব টেস্ট (২০২৬-১২-০৮-এ ৩১টি ফাইলে ৩৩৫টি টেস্ট পাস), আসল Postgres-এ | ১ মিনিট |
| `pnpm build` | প্রোডাকশন বিল্ড হয় কি না | ১ মিনিট |

সব একসাথে (Linux/Mac, বা Windows PowerShell 7):
```sh
pnpm lint && pnpm typecheck && pnpm check:i18n && pnpm test && pnpm build
```
Windows-এর পুরনো PowerShell (5)-এ `&&` চলে না; তখন একটা একটা করে চালান।

## টেস্ট চালানো

টেস্টের জন্য ডাটাবেস চালু থাকতে হবে (প্রজেক্ট ফোল্ডারে):
```sh
docker compose up -d db
pnpm test
```

- টেস্ট নিজেই `somiti_test` নামে আলাদা একটি ডাটাবেস বানায়, প্রতিবার মুছে নতুন করে, আর সব মাইগ্রেশন চালায়। আপনার `somiti` ডাটাবেসের ডাটা ছোঁয় না।
- এর জন্য `postgres` সুপারইউজার লাগে (ডিফল্ট `postgres:postgres@localhost:5432`)। অন্য হলে `TEST_ADMIN_URL` দিন ([গাইড ৩](03-configuration.md))।
- টেস্ট ফাইলগুলো একটির পর একটি চলে (একই ডাটাবেস ভাগ করে), তাই একসাথে দুটি `pnpm test` চালাবেন না।

**শুধু একটি ফাইল:**
```sh
pnpm test tests/ledger.test.ts
```
**নাম দিয়ে একটি টেস্ট:**
```sh
pnpm test tests/ledger.test.ts -t "balanced"
```

### কোন ফাইলে কী

| ফাইল | কী পরীক্ষা করে |
| --- | --- |
| `ledger.test.ts`, `vouchers.test.ts`, `day-end.test.ts`, `corrections.test.ts` | খাতার নিয়ম: ব্যালান্স, বদলানো যায় না, বন্ধ দিন, সংশোধন |
| `rls.test.ts` | এক সমিতি আরেকটির ডাটা দেখতে পায় না |
| `auth.test.ts` | লগইন কোড, মেয়াদ, ভুল চেষ্টা, সেশন |
| `members*.test.ts`, `nominees`, `photos`, `shares`, `exits`, `death-settlement`, `member-edits` | সদস্য সংক্রান্ত |
| `savings*.test.ts` | সঞ্চয়, উত্তোলন, জরিমানা |
| `loan*.test.ts`, `loans.test.ts` | ঋণ, জামিনদার, অবলোপন, ইমপোর্ট, পণ্য সংশোধন |
| `reports.test.ts`, `financial-statements.test.ts`, `dashboard.test.ts`, `sheet.test.ts` | রিপোর্ট ও ড্যাশবোর্ড |
| `money.test.ts`, `i18n.test.ts` | টাকার হিসাব (rounding), বাংলা সংখ্যা ও ভাষা |
| `collector-handover.test.ts` | মাঠকর্মীর টাকা অফিসে জমা |
| `opening-import.test.ts` | শুরুর ব্যালান্স CSV ইমপোর্ট |
| `settings.test.ts` | সমিতির সেটিংস ও স্টাফ |
| `sms-outbox.test.ts` | সদস্যদের SMS সারি |

নতুন ফিচার মানে নতুন টেস্ট: টাকা বা ডাটার নিয়ম ডাটাবেসে বসালে সেটা ভাঙার চেষ্টা করে এমন টেস্টও লিখুন (নমুনা: `tests/ledger.test.ts`)। সাহায্যকারী ফাংশন `tests/helpers.ts`-এ।

## CI (GitHub Actions)

ফাইল: `.github/workflows/ci.yml`। প্রতিটি PR আর `main`-এ push হলে চলে:

1. **check** job: Node 22-এ `pnpm install --frozen-lockfile` → lint → typecheck → i18n → মাইগ্রেশন schema-র সাথে মেলে কি না (`pnpm db:generate` চালিয়ে কোনো পরিবর্তন হলে ফেল) → টেস্ট (Postgres 16 সার্ভিসে) → build।
2. **docker** job: `docker-compose.yml` ঠিক আছে কি না আর অ্যাপের Docker image বিল্ড হয় কি না।

CI ফেল করলে PR পেজে "Details" চেপে কোন ধাপে ফেল দেখুন, আর নিজের কম্পিউটারে সেই কমান্ডটাই চালান।

> `pnpm install --frozen-lockfile` ফেল করলে মানে `package.json` বদলেছে কিন্তু `pnpm-lock.yaml` বদলানো হয়নি। নিজের কম্পিউটারে `pnpm install` চালিয়ে বদলে যাওয়া `pnpm-lock.yaml`-ও কমিট করুন।

## স্ক্রিন হাতে পরীক্ষা

ব্রাউজারে স্বয়ংক্রিয় (e2e) টেস্ট এখনো নেই। স্ক্রিনগুলো হাতে পরীক্ষার জন্য একটি বাংলা চেকলিস্ট (প্রায় ২১৫টি পয়েন্ট, স্ক্রিন ধরে) আছে, তবে রিপোতে নয়: leon-এর Claude প্রজেক্টের ফাইলে (`somiti-qa/checklist.md`); দরকার হলে তাঁর কাছে চেয়ে নিন। ইংরেজি ও বাংলা দুই ভাষায়, আর ফোনের মাপেও দেখে নিন।

পরের ধাপ: [গাইড ৬: সার্ভারে তোলা](06-deployment.md)
