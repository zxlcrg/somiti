# ৭. সমস্যা ও সমাধান

কিছু না চললে এখানে এরর মেসেজের কোনো শব্দ দিয়ে খুঁজুন (Ctrl+F)। সার্ভারের সমস্যার জন্য `deploy/RUNBOOK.bn.md`-এর প্রতিটি ধাপের "ব্যর্থ হলে কী দেখবেন" অংশও দেখুন।

**প্রথমে এই তিনটা দেখুন, বেশিরভাগ সমস্যা এখানেই:**
1. Docker চালু কি না: Windows/Mac-এ Docker Desktop খোলা আর "Engine running"; সবখানে `docker ps` এরর ছাড়া চলে।
2. `docker compose ps` চালালে `db` লাইনে `(healthy)` আছে কি না।
3. `git pull`-এর পর `pnpm install` আর `pnpm db:migrate` চালানো হয়েছে কি না।

---

## Node ও pnpm

### PowerShell: "running scripts is disabled on this system" / "cannot be loaded because running scripts is disabled"
Windows-এর নিরাপত্তা সেটিং pnpm-এর `.ps1` ফাইল চালাতে দিচ্ছে না। দুটি সমাধানের যেকোনো একটি:
- প্রতিবার `pnpm`-এর বদলে `pnpm.cmd` লিখুন (যেমন `pnpm.cmd dev`)।
- অথবা সাধারণ PowerShell-এ একবার চালান: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`

### `node -v` পুরনো ভার্সন দেখায় (যেমন v16)
কম্পিউটারে আগে থেকে পুরনো Node আছে। অ্যাডমিন PowerShell-এ `nvm use 24`, তারপর নতুন PowerShell খুলে আবার `node -v`। প্রজেক্টে Node 22 বা 24 লাগে।

### `pnpm` চালালে "not recognized" / "command not found", বা পুরনো ভার্সন / অদ্ভুত এরর
আলাদা করে ইনস্টল করা পুরনো pnpm থাকতে পারে, যা ভাঙা। corepack দিয়ে চালান:
```sh
corepack enable
pnpm -v        # প্রজেক্ট ফোল্ডারে 10.28.0 দেখাবে
```
তবুও না চললে `pnpm`-এর জায়গায় `corepack pnpm` লিখুন (যেমন `corepack pnpm install`)।

### corepack: "Cannot find matching keyid"
পুরনো corepack-এর সমস্যা। চালান: `npm install -g corepack@latest`, তারপর আবার `corepack enable`।

### `corepack enable`: "EPERM" / "permission denied"
Windows-এ PowerShell অ্যাডমিন হিসেবে খুলে চালান। Linux/Mac-এ nvm-এর Node ব্যবহার হচ্ছে কি না দেখুন (`which node` → `~/.nvm/...` দেখাবে)।

### Node 25 বা তার পরের ভার্সনে `corepack` পাওয়া যায় না
Node 25 থেকে corepack আর Node-এর সাথে আসে না। Node 24 ব্যবহার করুন (`nvm install 24`, `nvm use 24`)।

### `pnpm dev`: "Failed to load SWC binary" বা SWC ক্যাশ ফোল্ডারে লিখতে না পারা (Windows)
AppData ফোল্ডারের অনুমতির সমস্যা। [গাইড ২, অংশ ১.৫](02-local-setup.md)-এর মতো `SWC_NATIVE_BINDING_CACHE` সেট করুন, সব PowerShell বন্ধ করে আবার খুলুন।

### `pnpm install --frozen-lockfile` ফেল (CI-তে)
`package.json` বদলেছে কিন্তু `pnpm-lock.yaml` কমিট হয়নি। নিজের কম্পিউটারে `pnpm install` চালিয়ে `pnpm-lock.yaml` কমিট করুন।

---

## Docker

### "Cannot connect to the Docker daemon" / "error during connect" / "dockerDesktopLinuxEngine: The system cannot find the file specified"
Docker Desktop চালু নেই। খুলুন, "Engine running" না আসা পর্যন্ত অপেক্ষা করুন, আবার চেষ্টা করুন।

### Docker Desktop: "Virtualization support not detected" / WSL বা hypervisor এরর (Windows)
1. **অ্যাডমিন PowerShell**-এ:
   ```powershell
   wsl --install
   bcdedit /set hypervisorlaunchtype auto
   ```
2. Shut down না করে কম্পিউটার **Restart** করুন (Windows-এর fast startup-এর কারণে Shut down করে চালু করলে সেটিং কাজ করে না)।
3. তবুও না হলে BIOS/UEFI-তে Virtualization (Intel VT-x বা AMD-V/SVM) চালু করতে হবে। কম্পিউটারের মডেল অনুযায়ী আলাদা; চালুর সময় F2/Del চেপে BIOS-এ ঢুকে খুঁজুন।

### "port is already allocated" / "Ports are not available" / "address already in use" (5432)
কম্পিউটারে আলাদা PostgreSQL আগে থেকে চলছে। যেকোনো একটি:
- **সহজ:** সেটা বন্ধ করুন। Windows: `Win+R` → `services.msc` → `postgresql-x64-...` → Stop, আর Startup type "Manual" করুন। Linux: `sudo systemctl stop postgresql && sudo systemctl disable postgresql`। Mac (Homebrew): `brew services stop postgresql`।
- **অথবা পোর্ট বদলান:** `docker-compose.yml`-এ `"5432:5432"`-কে `"5433:5432"` করুন, `.env`-এর দুটি URL-এ `5432`-কে `5433` করুন, আর টেস্ট চালান এভাবে: Linux/Mac-এ `TEST_PG_PORT=5433 pnpm test`, Windows PowerShell-এ `$env:TEST_PG_PORT="5433"; pnpm test`। (`docker-compose.yml`-এর এই বদল কমিট করবেন না।)

### "service "db" has no container to start"
`docker compose down` চালানোর পর কন্টেইনার মুছে গেছে (ডাটা কিন্তু আছে)। `start`-এর বদলে চালান:
```sh
docker compose up -d db
```

### "429 Too Many Requests" / "toomanyrequests" (image নামানোর সময়)
Docker Hub থেকে কিছুক্ষণে অনেকবার নামানো হয়েছে। কয়েক মিনিট অপেক্ষা করে আবার চালান, বা Docker Desktop-এ নিজের Docker Hub অ্যাকাউন্ট দিয়ে Sign in করুন।

### `docker compose up --build`-এ migrate লগে ".env not found. Continuing without it."
স্বাভাবিক। কন্টেইনারের ভেতরে `.env` ফাইল নেই, সেটিং আসে `docker-compose.yml` থেকে। শেষে `Migrations applied.` এলেই ঠিক।

---

## ডাটাবেস ও মাইগ্রেশন

### `pnpm db:migrate` বা অ্যাপ: "ECONNREFUSED 127.0.0.1:5432" / "connect ECONNREFUSED"
ডাটাবেস চালু নেই বা এখনো তৈরি হচ্ছে। `docker compose up -d db`, তারপর `docker compose ps`-এ `(healthy)` আসা পর্যন্ত অপেক্ষা।

### "password authentication failed for user "somiti_owner"" (বা `somiti_app`)
ডাটাবেসের ইউজারগুলো শুধু **প্রথমবার**, খালি ডাটাবেস তৈরির সময় বানানো হয়। আগে অন্য কোনো সেটআপে এই Docker volume বানানো হয়ে থাকলে ইউজার বা পাসওয়ার্ড মেলে না।
- প্রথমে দেখুন `.env`-এর URL দুটো `.env.example`-এর মতো আছে কি না।
- কম্পিউটারের ডাটা দরকার না হলে নতুন করে শুরু করুন ([গাইড ৪](04-database.md)-এর "পুরো ডাটাবেস মুছে নতুন করে শুরু")। দরকার হলে আগে ব্যাকআপ নিন।

### "DATABASE_OWNER_URL is not set" / "DATABASE_URL is not set"
প্রজেক্ট ফোল্ডারে `.env` ফাইল নেই। `cp .env.example .env`।

### `git pull`-এর পর পেজে এরর: "column ... does not exist" / "relation ... does not exist"
নতুন মাইগ্রেশন চালানো হয়নি: `pnpm db:migrate`।

### মাইগ্রেশন: "already exists" বা চালানো মাইগ্রেশন নিয়ে গোলমাল
কেউ সম্ভবত আগে চালানো একটি মাইগ্রেশন ফাইল বদলেছে। চালানো মাইগ্রেশন কখনো বদলানো যায় না; বদলটা ফিরিয়ে নিয়ে নতুন মাইগ্রেশন বানান ([গাইড ৪](04-database.md))। নিজের কম্পিউটারে শুধু ডেমো ডাটা থাকলে ডাটাবেস নতুন করে শুরু করাও চলে।

### এরর কোড `SM0xx` (যেমন `SM002`, `SM020`)
এটা বাগ নয়, ডাটাবেসের নিয়ম কোনো অবৈধ কাজ আটকেছে (যেমন পোস্ট হওয়া এন্ট্রি বদলানো, বন্ধ দিনে পোস্ট, ব্যালান্স না মেলা)। কোনটার কী মানে তা `drizzle/` ফোল্ডারে ওই কোড লিখে খুঁজলে মাইগ্রেশনের মন্তব্যে পাবেন।

---

## লগইন

### লগইন কোড কোথায়?
`pnpm dev` চলা টার্মিনালে `[sms] to +8801...: Your Somiti sign-in code is ......` লাইনে (বাংলায় থাকলে "আপনার সমিতি লগইন কোড ...")। ব্রাউজারের Console-এও (F12 → Console)। পুরো অ্যাপ Docker-এ চালালে: `docker compose logs -f app`।

### "Send code" চাপলাম, কিন্তু টার্মিনালে কোনো কোড এলো না
- **নম্বরটি ওই সমিতিতে নিবন্ধিত নয়।** নিরাপত্তার জন্য স্ক্রিন সবসময় "কোড পাঠানো হয়েছে" বলে, নম্বর থাকুক বা না থাকুক। ডেমোতে `01700-000000`, `01700-000001`, `01700-000002` ব্যবহার করুন।
- **"Too many codes requested" / "অনেকবার কোড চাওয়া হয়েছে":** এক নম্বরে ঘণ্টায় ৫টির বেশি কোড চাওয়া হয়েছে। অন্য ডেমো নম্বর ব্যবহার করুন বা এক ঘণ্টা অপেক্ষা করুন। **শুধু নিজের কম্পিউটারে** তাড়াতাড়ি খুলতে:
  ```sh
  docker compose exec -T db psql -U postgres -d somiti -c "DELETE FROM otp_challenge;"
  ```
  (সার্ভারে এটা কখনো চালাবেন না। PR #38-এর পর আরও একটি নিয়ম আছে: একজনের ২৪ ঘণ্টায় ১০ বার ভুল কোড দিলে ২৪ ঘণ্টা লক; খোলার নিয়ম রানবুকের ধাপ ৯-এ।)

### "We couldn't find a somiti with that code" / "এই কোডের কোনো সমিতি পাওয়া যায়নি"
এই কম্পিউটারের ডাটাবেসে সমিতি নেই। `pnpm db:seed` চালান (সমিতি কোড `demo`)।

### "Something went wrong on our side" / লগইনে সার্ভার এরর
`pnpm dev` টার্মিনালে লাল এরর দেখুন। সাধারণত ডাটাবেস বন্ধ (`ECONNREFUSED`) বা মাইগ্রেশন বাকি।

### ফোন থেকে লগইন করলে আবার লগইন পেজে ফিরে আসে
- `pnpm dev`-এ: `DEV_ORIGINS` দিয়ে চালান ([গাইড ২, অংশ ৪](02-local-setup.md))। টার্মিনালে "Blocked cross-origin request" দেখালে এটাই কারণ।
- Docker-এর প্রোডাকশন মোডে: সেখানে লগইন কুকি শুধু HTTPS বা `localhost`-এ চলে; ফোনে দেখতে `pnpm dev` ব্যবহার করুন।

### প্রোডাকশন মোডে: "AUTH_SECRET is not set" / "MEMBER_DATA_KEY is not set" / "No SMS gateway is configured"
`.env`-এ (Docker-এ চালালে) বা `deploy/.env`-এ (সার্ভারে) `AUTH_SECRET`, `MEMBER_DATA_KEY` আর `SMS_CONSOLE=1` বসান ([গাইড ৩](03-configuration.md))।

### "MEMBER_DATA_KEY must be 32 bytes, base64url-encoded"
চাবিটা ভুলভাবে বানানো বা কপি করতে গিয়ে কেটে গেছে। [গাইড ৩](03-configuration.md)-এর কমান্ড দিয়ে বানান। আগে থেকে NID রাখা ডাটাবেসে চাবি বদলালে পুরনো NID আর পড়া যাবে না।

---

## অন্যান্য

### পোর্ট 3000 ব্যস্ত
অন্য কোনো অ্যাপ 3000-এ চলছে। Next.js নিজে থেকে পরের খালি পোর্ট (3001...) নেয় আর টার্মিনালে `Local: http://localhost:3001` দেখায়; সেই ঠিকানা খুলুন। নির্দিষ্ট পোর্টে চালাতে: `pnpm dev -p 3001`।

### টেস্ট: "password authentication failed for user "postgres""
টেস্ট `postgres:postgres` ধরে নেয়। অন্য পাসওয়ার্ড হলে `TEST_ADMIN_URL` সেট করুন ([গাইড ৩](03-configuration.md))।

### Windows থেকে সার্ভারে ফাইল কপি করার পর `.sh` স্ক্রিপ্ট চলে না ("bad interpreter" / `$'\r'`)
Windows লাইনের শেষে আলাদা চিহ্ন (CRLF) বসায়। সার্ভারে ফাইল কপি করবেন না, সবসময় সার্ভারেই `git clone` করুন (রানবুকের ধাপ ২)।

### বাংলায় সময় "PM" দেখায়
জানা সমস্যা, পরে ঠিক করা হবে। হিসাবে কোনো প্রভাব নেই।

### এখানে নেই এমন সমস্যা
এরর মেসেজটা পুরো কপি করে রাখুন (স্ক্রিনশট নয়, লেখা), কোন কমান্ড চালাচ্ছিলেন আর কোন কম্পিউটারে তা লিখে ডেভেলপার বা Claude-কে দিন। সমাধান হলে এই গাইডে যোগ করুন।
