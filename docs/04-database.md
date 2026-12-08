# ৪. ডাটাবেস, মাইগ্রেশন, ব্যাকআপ ও রিস্টোর

এই গাইড নিজের কম্পিউটারের (ডেভেলপমেন্ট) ডাটাবেস নিয়ে। সার্ভারের ব্যাকআপ-রিস্টোর আলাদা আর স্বয়ংক্রিয়, সেটা `deploy/RUNBOOK.bn.md`-এর ধাপ ৬-এ (PR #38)।

## গঠন

- ডাটাবেস: PostgreSQL 16, Docker কন্টেইনারে (`docker-compose.yml`-এর `db` সার্ভিস)। ডাটা থাকে Docker volume `pgdata`-তে, তাই কন্টেইনার বন্ধ বা মুছলেও ডাটা থাকে।
- ডাটাবেসের নাম `somiti`। তিনটি ইউজার:

| ইউজার | পাসওয়ার্ড (শুধু ডেভে) | কাজ |
| --- | --- | --- |
| `postgres` | `postgres` | সুপারইউজার। RLS-এর বাইরে, তাই সব সমিতির সব সারি দেখে। শুধু রক্ষণাবেক্ষণ আর টেস্টের জন্য। |
| `somiti_owner` | `somiti_owner_dev` | টেবিলের মালিক; মাইগ্রেশন চালায় |
| `somiti_app` | `somiti_app_dev` | অ্যাপ এটা দিয়ে চলে; RLS মানতে বাধ্য, পোস্ট হওয়া এন্ট্রি বদলাতে পারে না |

ইউজারগুলো প্রথমবার কন্টেইনার চালুর সময় `docker/postgres/init.sql` বানায়। পোর্ট `5432`।

## ডাটাবেসে সরাসরি ঢোকা (psql)

```sh
docker compose exec db psql -U postgres -d somiti
```
বের হতে `\q`। কিছু কাজের কমান্ড: `\dt` (টেবিলের তালিকা), `\d member` (একটি টেবিলের গঠন)।

> ⚠️ `postgres` ইউজার সব নিয়ম এড়াতে পারে। এখানে হাতে `UPDATE`/`DELETE` চালাবেন না, যদি না ঠিক জানেন কী করছেন। টাকার হিসাবের ভুল সবসময় অ্যাপের "সংশোধন" (Corrections) বা উল্টো ভাউচার দিয়ে ঠিক করতে হয়।

`somiti_app` হিসেবে ঢুকলে কোনো সারি দেখাবে না, কারণ কোন সমিতি তা বলা নেই (RLS)। এটা ঠিক আছে।

## মাইগ্রেশন

টেবিলের গঠন বদলানোর প্রতিটি ধাপ `drizzle/` ফোল্ডারে একটি নম্বরওয়ালা SQL ফাইল (`0000_...` থেকে এখন `0054_...` পর্যন্ত)। কোনগুলো চালানো হয়ে গেছে, ডাটাবেস তা `drizzle.__drizzle_migrations` টেবিলে মনে রাখে।

**চালানো** (নতুন কোড আনার পর সবসময়):
```sh
pnpm db:migrate
```
শুধু বাকিগুলো চালায়। একাধিকবার চালালেও ক্ষতি নেই।

### নতুন মাইগ্রেশন বানানো (ডেভেলপারদের জন্য)

1. **টেবিল/কলাম/enum:** `src/db/schema/` এর ফাইল বদলান, তারপর:
   ```sh
   pnpm db:generate
   ```
   এটা `drizzle/` এ নতুন SQL ফাইল আর `drizzle/meta/`-তে snapshot বানায়। SQL ফাইলটা পড়ে দেখুন।
2. **trigger, RLS, GRANT, ফাংশন** (যা schema ফাইলে লেখা যায় না):
   ```sh
   pnpm db:generate --custom --name=my_feature_guards_rls
   ```
   একটি খালি ফাইল তৈরি হয়, সেখানে হাতে SQL লিখুন। প্রতিটি স্টেটমেন্টের পরে `--> statement-breakpoint` লাইন দিন (দেখুন `drizzle/0054_death_settlement_guards_rls.sql`)।
3. `pnpm db:migrate` চালিয়ে দেখুন, তারপর `pnpm test`।

**নিয়ম:**
- নতুন প্রতিটি টেবিলে `ENABLE` আর `FORCE ROW LEVEL SECURITY`, একটি tenant policy, আর `somiti_app`-কে শুধু যতটুকু দরকার ততটুকু `GRANT` দিতে হবে। আগের `*_rls.sql` ফাইলগুলো নমুনা।
- যে মাইগ্রেশন একবার `main`-এ চলে গেছে সেটা **কখনো বদলাবেন না**; নতুন মাইগ্রেশন দিয়ে ঠিক করুন। সার্ভারে পুরনোটা আর আবার চলবে না।
- নতুন এরর কোড দিলে `SM0xx` ধারা ধরে পরের নম্বর নিন আর মাইগ্রেশনের মাথায় মন্তব্যে লিখুন।
- CI দেখে `pnpm db:generate` চালালে কিছু বদলায় কি না; বদলালে CI ফেল করে ("Run pnpm db:generate and commit the migration")।

## ডেমো ডাটা

```sh
pnpm db:seed
```
প্রতিবার একটি নতুন ডেমো সমিতি বানায় (প্রথমটির কোড `demo`, পরেরগুলোর `demo-<সংখ্যা>`)। আগের কিছু মোছে না।

## পুরো ডাটাবেস মুছে নতুন করে শুরু

> ⚠️ এতে কম্পিউটারের ডাটাবেসের **সব ডাটা চিরতরে মুছে যায়।** দরকার হলে আগে নিচের নিয়মে ব্যাকআপ নিন।

```sh
docker compose down -v
docker compose up -d db
pnpm db:migrate
pnpm db:seed
```
(`down -v`-এর পর `db` আবার `(healthy)` হওয়া পর্যন্ত ১০-২০ সেকেন্ড অপেক্ষা করে `pnpm db:migrate` চালান; `docker compose ps` দিয়ে দেখুন।)

## নিজের কম্পিউটারের ডাটার ব্যাকআপ

বড় কোনো আপডেটের আগে বা অন্য কম্পিউটারে ডাটা নিতে। ডাটাবেস চালু থাকতে হবে (`docker compose ps`-এ `(healthy)`)। প্রজেক্ট ফোল্ডারে চালান (Windows PowerShell, Linux, Mac সবখানে একই):

```sh
docker compose exec -T db pg_dump -U postgres -d somiti -Fc -f /tmp/somiti.dump
docker compose cp db:/tmp/somiti.dump ../somiti-backup.dump
docker compose exec -T db rm /tmp/somiti.dump
```
ব্যাকআপ ফাইল `somiti-backup.dump` তৈরি হয় প্রজেক্ট ফোল্ডারের **বাইরে**, এক ধাপ ওপরে (Windows-এ `D:\somiti` হলে `D:\somiti-backup.dump`)। এটা কোনো নিরাপদ জায়গায় সরিয়ে নাম বদলে তারিখ দিন (যেমন `somiti-2026-12-08.dump`)।

> ⚠️ ব্যাকআপে সদস্যদের তথ্য থাকে। ফাইলটা প্রজেক্ট ফোল্ডারের ভেতরে রাখবেন না, Git-এ কমিট করবেন না, কাউকে পাঠাবেন না। (ভুল করে ভেতরে রাখলেও `.gitignore` `*.dump` ফাইল আটকায়।)

> Windows-এ `pg_dump ... > backup.sql` এভাবে PowerShell-এর `>` দিয়ে ফাইলে লিখবেন না: পুরনো PowerShell ফাইলটা অন্য এনকোডিংয়ে (UTF-16) লেখে, তখন রিস্টোর ভেঙে যায়। উপরের পদ্ধতিতে ফাইলটা কন্টেইনারের ভেতরে লেখা হয়, তাই এই সমস্যা নেই।

## ব্যাকআপ থেকে ফেরত আনা (রিস্টোর)

> ⚠️ এতে **এখনকার ডাটাবেস পুরো মুছে** ব্যাকআপের অবস্থা বসে। দরকার হলে আগে এখনকারটারও ব্যাকআপ নিন।

1. `pnpm dev` বন্ধ করুন (Ctrl+C)।
2. ডাটাবেস চালু করুন আর `(healthy)` আসা পর্যন্ত অপেক্ষা করুন:
   ```sh
   docker compose up -d db
   docker compose ps
   ```
3. ব্যাকআপ ফাইলটা প্রজেক্ট ফোল্ডারের এক ধাপ ওপরে `somiti-backup.dump` নামে রাখুন (Windows-এ `D:\somiti-backup.dump`), তারপর প্রজেক্ট ফোল্ডারে:
   ```sh
   docker compose cp ../somiti-backup.dump db:/tmp/restore.dump
   docker compose exec -T db psql -U postgres -c "DROP DATABASE somiti WITH (FORCE);" -c "CREATE DATABASE somiti OWNER somiti_owner;"
   docker compose exec -T db pg_restore -U postgres -d somiti --no-owner --role=somiti_owner --exit-on-error --single-transaction /tmp/restore.dump
   docker compose exec -T db rm /tmp/restore.dump
   pnpm db:migrate
   ```
   `pg_restore` কোনো এরর দেখালে রিস্টোর পুরো বাতিল হয় (অর্ধেক হয় না); এররটা কপি করে ডেভেলপারকে দেখান। শেষ লাইনটা পুরনো ব্যাকআপে নতুন মাইগ্রেশনগুলো বসায়।
4. **ঠিক আছে কি না দেখুন:**
   ```sh
   docker compose exec -T db psql -U postgres -d somiti -c "SELECT (SELECT count(*) FROM tenant) AS somitis, (SELECT count(*) FROM member) AS members, (SELECT count(*) FROM journal_entry) AS entries;"
   ```
   সমিতি, সদস্য আর এন্ট্রির সংখ্যা ব্যাকআপের সময়ের মতো হওয়া উচিত (ডেমো ডাটায় ১, ৬, ১৭)। তারপর `pnpm dev` চালিয়ে আগের মতো লগইন করুন।

**অন্য কম্পিউটারে ডাটা নেওয়া:** নতুন কম্পিউটারে [গাইড ২](02-local-setup.md)-এর ৩.৫ পর্যন্ত করুন (ডাটাবেস চালু ও মাইগ্রেশন), তারপর উপরের রিস্টোর। `pnpm db:seed` চালাবেন না। দুই কম্পিউটারে `.env`-এর `MEMBER_DATA_KEY` একই হতে হবে, না হলে NID পড়া যাবে না।

পুরো ডাটাবেস একসাথেই ফেরত আসে; একটি সমিতি আলাদা করে ফেরানোর ব্যবস্থা নেই।

## PostgreSQL-এর বড় ভার্সন বদলানো (যেমন 16 থেকে 17)

শুধু `docker-compose.yml`-এ image-এর নম্বর বদলালে ডাটাবেস চালু হবে না, কারণ ডাটা ফাইলের ফরম্যাট আলাদা। নিয়ম: আগে ব্যাকআপ, তারপর নতুন ভার্সনে খালি ডাটাবেস (`docker compose down -v`, image বদল, `up -d db`), তারপর রিস্টোর। সার্ভারে এটা করার আগে ডেভেলপারের সাথে পরিকল্পনা করুন।

## হাতে ডাটা ঠিক করার নিয়ম

খুব দরকার হলে (যেমন সদস্যের তথ্য সরাসরি ঠিক করা), ট্রানজেকশনের শুরুতে কোন সমিতি, কে আর কেন করছে তা বলতে হয়। `app.user_id` না দিলে ডাটাবেস আটকে দেয় (এরর `SM022`), আর `app.tenant_id` না দিলে ইতিহাস লেখা যায় না ("violates row-level security policy")। id দুটো বের করতে:
```sql
SELECT t.id AS tenant_id, u.id AS user_id, u.name_en
FROM tenant t
JOIN app_user u ON u.tenant_id = t.id
JOIN user_role r ON r.user_id = u.id AND r.role = 'admin'
WHERE t.slug = 'demo';
```
তারপর:
```sql
BEGIN;
SET LOCAL app.tenant_id = '<সমিতির tenant_id>';
SET LOCAL app.user_id = '<একজন আসল অ্যাডমিনের user_id>';
SET LOCAL app.edit_reason = '<কেন বদলানো হচ্ছে>';
-- এখানে UPDATE
COMMIT;
```
এতে পরিবর্তনটা অ্যাপের ইতিহাসেও দেখা যায়। প্রোডাকশনে এমন কিছু করার আগে অবশ্যই ব্যাকআপ নিন।

পরের ধাপ: [গাইড ৫: টেস্ট ও CI](05-testing.md)
