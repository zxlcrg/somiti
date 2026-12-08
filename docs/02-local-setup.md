# ২. নতুন কম্পিউটারে চালানো (লোকাল সেটআপ)

এই গাইড ধরে একটি একদম নতুন কম্পিউটারে সমিতি চালু করা যায়। প্রথমবার পুরোটা করতে ৩০ থেকে ৬০ মিনিট লাগে (বেশিরভাগ সময় ডাউনলোডে)। এরপর প্রতিদিন চালু করতে লাগে ১ মিনিট ([অংশ ৫](#৫-প্রতিদিন-চালু-ও-বন্ধ-করা))।

> এটা **নিজের কম্পিউটারে দেখা, শেখা আর ডেভেলপ করার** জন্য। আসল সমিতির ডাটা রাখার সার্ভার বানাতে [গাইড ৬](06-deployment.md) দেখুন। এখানকার পাসওয়ার্ডগুলো সবার জানা, তাই এই সেটআপে আসল সদস্যদের তথ্য রাখবেন না।

## যা লাগবে

| জিনিস | কোন ভার্সন | কী কাজে |
| --- | --- | --- |
| কম্পিউটার | কমপক্ষে ৮ GB RAM, ১০ GB খালি জায়গা | |
| Git | যেকোনো নতুন ভার্সন | কোড নামানো |
| Node.js | **24** (22-ও চলে; 25 বা তার পরের ভার্সনে corepack নেই, তাই ব্যবহার করবেন না) | অ্যাপ চালানো |
| pnpm | 10.28.0 (corepack নিজেই ঠিক ভার্সন নামায়) | প্যাকেজ ইনস্টল |
| Docker | Docker Desktop (Windows/Mac) বা Docker Engine (Linux) | ডাটাবেস (PostgreSQL 16) চালানো |
| ব্রাউজার | Chrome, Edge বা Firefox | অ্যাপ দেখা |

> আলাদা করে PostgreSQL ইনস্টল করার দরকার নেই, Docker-ই চালায়। আগে থেকে PostgreSQL ইনস্টল থাকলে পোর্ট নিয়ে ঝামেলা হতে পারে ([গাইড ৭](07-troubleshooting.md) দেখুন)।

---

## ১. Windows-এ টুল ইনস্টল (Windows 10/11)

সব কমান্ড **PowerShell**-এ চালাবেন। Start মেনুতে "PowerShell" লিখে খুঁজুন। যেখানে "অ্যাডমিন PowerShell" বলা আছে, সেখানে PowerShell-এর ওপর রাইট-ক্লিক করে **Run as administrator** বেছে নিন।

### ১.১ Git

1. <https://git-scm.com/download/win> থেকে ইনস্টলার নামিয়ে চালান। সব প্রশ্নে ডিফল্ট রেখে Next চাপুন।
2. নতুন PowerShell খুলে দেখুন: `git --version` লিখলে `git version 2.x` দেখাবে।

### ১.২ Node.js 24 (nvm-windows দিয়ে)

nvm দিয়ে একাধিক Node ভার্সন রাখা আর বদলানো যায়। কম্পিউটারে পুরনো Node থাকলেও সমস্যা হয় না।

1. <https://github.com/coreybutler/nvm-windows/releases> থেকে সর্বশেষ `nvm-setup.exe` নামিয়ে ইনস্টল করুন।
2. **অ্যাডমিন PowerShell** খুলে চালান:
   ```powershell
   nvm install 24
   nvm use 24
   ```
3. **ঠিক আছে কি না দেখুন:** নতুন একটি PowerShell খুলে `node -v` লিখুন। `v24.` দিয়ে শুরু হওয়া কিছু দেখাবে। অন্য ভার্সন দেখালে আবার অ্যাডমিন PowerShell-এ `nvm use 24` চালান।

### ১.৩ pnpm (corepack দিয়ে)

**অ্যাডমিন PowerShell**-এ:
```powershell
corepack enable
```
প্রজেক্ট নামানোর পরে (অংশ ৩) প্রজেক্ট ফোল্ডারে `pnpm -v` লিখলে `10.28.0` দেখাবে। প্রথমবার "Corepack is about to download..." লিখে নিজে থেকে নামিয়ে নেয়, এটা স্বাভাবিক।

> **PowerShell যদি বলে "running scripts is disabled on this system"**, তাহলে সব জায়গায় `pnpm`-এর বদলে `pnpm.cmd` লিখুন (যেমন `pnpm.cmd dev`)। স্থায়ীভাবে ঠিক করতে চাইলে সাধারণ PowerShell-এ একবার চালান:
> ```powershell
> Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
> ```

### ১.৪ Docker Desktop

1. **অ্যাডমিন PowerShell**-এ WSL চালু করুন, তারপর কম্পিউটার রিস্টার্ট দিন:
   ```powershell
   wsl --install
   ```
2. <https://www.docker.com/products/docker-desktop/> থেকে Docker Desktop নামিয়ে ইনস্টল করুন (ডিফল্ট সেটিংস, "Use WSL 2" টিক দেওয়া থাকবে)।
3. Docker Desktop খুলুন। অ্যাকাউন্ট খুলতে বা Sign in করতে বললে "Skip" বা "Continue without signing in" চাপুন। নিচের বাম কোণে সবুজ "Engine running" না আসা পর্যন্ত অপেক্ষা করুন।
4. **ঠিক আছে কি না দেখুন:** PowerShell-এ `docker ps` লিখলে এরর ছাড়া একটি খালি টেবিলের মাথা (`CONTAINER ID IMAGE ...`) দেখাবে।

Docker "Virtualization" বা "hypervisor" নিয়ে এরর দিলে [গাইড ৭](07-troubleshooting.md)-এর Docker অংশ দেখুন।

### ১.৫ (শুধু দরকার হলে) SWC ক্যাশ ফোল্ডার

কোনো কোনো Windows কম্পিউটারে `pnpm dev` চালালে SWC নিয়ে "Failed to load SWC binary" বা ক্যাশ ফোল্ডারে লিখতে না পারার এরর আসে (AppData ফোল্ডারের অনুমতির কারণে)। তখন সাধারণ PowerShell-এ একবার চালান, তারপর সব PowerShell বন্ধ করে আবার খুলুন:
```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.swc-cache"
[Environment]::SetEnvironmentVariable("SWC_NATIVE_BINDING_CACHE", "$env:USERPROFILE\.swc-cache", "User")
```

এরপর [অংশ ৩](#৩-প্রজেক্ট-নামানো-ও-প্রথমবার-চালু-করা)-এ যান।

---

## ২. Linux (Ubuntu) বা Mac-এ টুল ইনস্টল

সব কমান্ড **Terminal**-এ চালাবেন।

### ২.১ Git

- Ubuntu: `sudo apt update && sudo apt install -y git curl`
- Mac: Terminal-এ `git --version` লিখুন। Git না থাকলে Mac নিজেই "Command Line Tools" ইনস্টল করতে বলবে, Install চাপুন।

### ২.২ Node.js 24 (nvm দিয়ে)

```sh
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.5/install.sh | bash
```
Terminal বন্ধ করে নতুন Terminal খুলুন, তারপর:
```sh
nvm install 24
node -v          # v24.x দেখাবে
corepack enable  # pnpm চালু করে
```
`corepack enable` "permission denied" দিলে `sudo` ব্যবহার করবেন না; বরং `which node` চালিয়ে দেখুন nvm-এর ফোল্ডার (`~/.nvm/...`) দেখাচ্ছে কি না। না দেখালে নতুন Terminal খুলে `nvm use 24` চালান।

### ২.৩ Docker

- **Ubuntu:**
  ```sh
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker $USER
  ```
  তারপর লগআউট করে আবার লগইন করুন (বা কম্পিউটার রিস্টার্ট)। **দেখুন:** `docker ps` এরর ছাড়া চলবে।
- **Mac:** <https://www.docker.com/products/docker-desktop/> থেকে Docker Desktop (Apple chip হলে "Apple Silicon", পুরনো Mac হলে "Intel") নামিয়ে ইনস্টল করে খুলুন। **দেখুন:** `docker ps` এরর ছাড়া চলবে।

---

## ৩. প্রজেক্ট নামানো ও প্রথমবার চালু করা

এই অংশ সব অপারেটিং সিস্টেমে একই। Windows-এ PowerShell, Linux/Mac-এ Terminal ব্যবহার করুন (এই গাইডে দুটোকেই "টার্মিনাল" বলা হয়েছে)। Windows-এ এখান থেকে **সাধারণ** PowerShell ব্যবহার করুন (Run as administrator ছাড়া)। `pnpm` না চললে `pnpm.cmd` লিখুন।

### ৩.১ কোড নামানো

রিপোটি প্রাইভেট, তাই GitHub-এ এতে অনুমতি থাকা অ্যাকাউন্ট লাগবে। প্রথমবার `git clone` করলে GitHub-এ লগইন করতে একটি উইন্ডো আসবে।

Windows (যেমন D ড্রাইভে):
```powershell
cd D:\
git clone https://github.com/zxlcrg/somiti.git
cd somiti
```
Linux/Mac:
```sh
cd ~
git clone https://github.com/zxlcrg/somiti.git
cd somiti
```

এখন থেকে **"প্রজেক্ট ফোল্ডার"** মানে এই `somiti` ফোল্ডার (Windows-এ `D:\somiti`, Linux/Mac-এ `~/somiti`)। নতুন টার্মিনাল খুললে প্রতিবার আগে সেখানে যেতে হবে: `cd D:\somiti` (বা `cd ~/somiti`)। Windows-এ আরেকটি সহজ উপায়: File Explorer-এ `somiti` ফোল্ডার খুলে ওপরের ঠিকানার ঘরে `powershell` লিখে Enter চাপুন।

### ৩.২ প্যাকেজ ইনস্টল

```sh
pnpm install
```
প্রথমবার কয়েক মিনিট লাগতে পারে। শেষে `Done in ...` দেখাবে।

### ৩.৩ `.env` ফাইল বানানো

```sh
cp .env.example .env
```
(Windows PowerShell-এও `cp` কাজ করে।) নিজের কম্পিউটারে ডেভেলপ করতে `.env`-এ কিছু বদলাতে হয় না। প্রতিটি লাইনের মানে [গাইড ৩](03-configuration.md)-এ।

### ৩.৪ ডাটাবেস চালু করা

Docker চালু আছে কি না দেখে নিন (Windows/Mac-এ Docker Desktop খোলা; Linux-এ `docker ps` এরর ছাড়া চলে), তারপর:
```sh
docker compose up -d db
```
প্রথমবার PostgreSQL নামাতে ১-২ মিনিট লাগে। **ঠিক আছে কি না দেখুন:**
```sh
docker compose ps
```
`db` লাইনে `(healthy)` লেখা আসা পর্যন্ত ১০-২০ সেকেন্ড অপেক্ষা করে আবার চালান।

প্রথমবার চালুর সময় ডাটাবেস নিজেই `somiti` নামের ডাটাবেস আর দুটি ইউজার (`somiti_owner`, `somiti_app`) বানায় (`docker/postgres/init.sql`)।

### ৩.৫ টেবিল তৈরি (মাইগ্রেশন)

```sh
pnpm db:migrate
```
শেষে `Migrations applied.` দেখাবে।

### ৩.৬ ডেমো ডাটা (ঐচ্ছিক, কিন্তু প্রথমবার করুন)

```sh
pnpm db:seed
```
এটা একটি "Demo Somiti" বানায়: ৬ জন সদস্য, কিছু শেয়ার, সঞ্চয়, ভাউচার আর তিনজন স্টাফ। শেষে একটি ট্রায়াল ব্যালান্স আর লগইনের তথ্য দেখায়। (তারিখ বাংলাদেশের সময়ে, তাই অন্য দেশে রাতে চালালে পরের দিনের তারিখ দেখাতে পারে।)

> `pnpm db:seed` দ্বিতীয়বার চালালে আরেকটি নতুন ডেমো সমিতি তৈরি হয়, যার কোড `demo-` দিয়ে শুরু (যেমন `demo-1765226400000`)। আগের `demo` থেকেই যায়।

### ৩.৭ অ্যাপ চালু করা

```sh
pnpm dev
```
`✓ Ready` দেখালে ব্রাউজারে খুলুন: <http://localhost:3000/sign-in>

**এই টার্মিনাল বন্ধ করবেন না।** অ্যাপ এখানে চলছে, আর লগইন কোডও এখানেই আসবে। অন্য কোনো কমান্ড চালাতে হলে আরেকটি টার্মিনাল খুলে আবার প্রজেক্ট ফোল্ডারে যান।

### ৩.৮ লগইন

| কে | সমিতি কোড | মোবাইল |
| --- | --- | --- |
| অ্যাডমিন (ক্যাশিয়ারও) | `demo` | `01700-000000` |
| সম্পাদক (অনুমোদন দেখতে) | `demo` | `01700-000001` |
| মাঠকর্মী (কালেকশন শিট) | `demo` | `01700-000002` |

1. সমিতি কোড আর মোবাইল দিয়ে **Send code** চাপুন।
2. `pnpm dev` চলা টার্মিনালে তাকান। এমন একটি লাইন আসবে:
   ```
   [sms] to +8801700000000: Your Somiti sign-in code is 525540. It expires in 5 minutes. Never share it.
   ```
   স্ক্রিনের ভাষা বাংলা হলে লাইনটা বাংলায় আসে ("আপনার সমিতি লগইন কোড ...")। ডেভেলপমেন্টে কোডটি ব্রাউজারের Console-এও দেখায় (F12 চেপে Console ট্যাব)।
3. ৬ সংখ্যার কোডটি (এখানে `525540`) ব্রাউজারে বসান। ড্যাশবোর্ড খুলবে। ✅

> এক নম্বরে **ঘণ্টায় সর্বোচ্চ ৫টি কোড** পাঠানো যায়, আর একটির পর আরেকটি পাঠাতে ১ মিনিট অপেক্ষা করতে হয়। বারবার চেষ্টা করে আটকে গেলে অন্য ডেমো নম্বর ব্যবহার করুন, বা [গাইড ৭](07-troubleshooting.md)-এর "কোড আসছে না" অংশ দেখুন।

---

## ৪. একই Wi-Fi-তে ফোন বা অন্য কম্পিউটার থেকে খোলা

মাঠকর্মীর স্ক্রিন ফোনে কেমন দেখায় তা পরীক্ষা করতে:

1. কম্পিউটারের লোকাল IP বের করুন:
   - Windows: `ipconfig` চালিয়ে Wi-Fi অংশের `IPv4 Address` (যেমন `192.168.1.20`)।
   - Mac: `ipconfig getifaddr en0`। Linux: `hostname -I`।
2. `pnpm dev` বন্ধ করে (Ctrl+C) সেই IP জানিয়ে আবার চালু করুন:
   - Windows PowerShell:
     ```powershell
     $env:DEV_ORIGINS="192.168.1.20"; pnpm dev
     ```
   - Linux/Mac:
     ```sh
     DEV_ORIGINS=192.168.1.20 pnpm dev
     ```
3. ফোনের ব্রাউজারে খুলুন: `http://192.168.1.20:3000/sign-in`

`DEV_ORIGINS` না দিলে পেজ খোলে কিন্তু লগইনের পর আবার লগইন পেজে ফিরে আসে (Next.js নিরাপত্তার জন্য বাইরের ডিভাইস আটকায়)। Windows Firewall অনুমতি চাইলে "Private networks" এ Allow দিন।

---

## ৫. প্রতিদিন চালু ও বন্ধ করা

**চালু:** Docker Desktop খুলুন (Linux-এ দরকার নেই), টার্মিনাল খুলে:
```sh
cd D:\somiti
docker compose up -d db
pnpm dev
```
(Linux/Mac-এ প্রথম লাইন `cd ~/somiti`।) তারপর ব্রাউজারে <http://localhost:3000>।

**বন্ধ:** `pnpm dev` টার্মিনালে Ctrl+C, তারপর চাইলে:
```sh
docker compose stop db
```
ডাটা মুছে যায় না, পরের বার চালু করলে সব থাকে।

**নতুন কোড আনা** (`pnpm dev` বন্ধ রেখে, বা আরেকটি টার্মিনালে):
```sh
git pull
pnpm install
pnpm db:migrate
```

> ⚠️ `docker compose down -v` চালাবেন না, যদি না ইচ্ছা করে সব ডাটা মুছতে চান। `-v` মানে ডাটাবেসের সব ডাটা মুছে ফেলা। (শুধু `docker compose down` ডাটা রাখে।)

---

## ৬. বিকল্প: পুরো অ্যাপ Docker-এ চালানো (প্রোডাকশন মোডে)

সার্ভারে অ্যাপ যেমন চলবে, নিজের কম্পিউটারে তেমনটা দেখতে চাইলে। অ্যাপ চালাতে Node লাগে না, তবে চাবি বানাতে আর ডেমো ডাটা দিতে Node লাগে।

> ⚠️ আগে `pnpm dev` দিয়ে যে ডাটাবেস ব্যবহার করেছেন, এই মোডও সেটাই ব্যবহার করে। আগে `MEMBER_DATA_KEY` খালি ছিল আর এখন বসাবেন, তাই আগের সদস্যদের NID এই মোডে পড়া যাবে না (NID দেখাতে গেলে এরর আসবে)। শুধু দেখার জন্য হলে চলে; নিয়মিত ব্যবহার করলে একটাই চাবি রাখুন ([গাইড ৩](03-configuration.md))।

1. `.env`-এ এই তিনটা লাইন পূরণ করুন। `AUTH_SECRET` আর `MEMBER_DATA_KEY`-এর জন্য দুবার আলাদা করে এই কমান্ড চালিয়ে যা আসে সেটা বসান:
   ```sh
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```
   ```
   AUTH_SECRET=<প্রথম মান>
   MEMBER_DATA_KEY=<দ্বিতীয় মান>
   SMS_CONSOLE=1
   ```
2. চালান:
   ```sh
   docker compose up -d --build
   ```
   প্রথমবার ৫-১০ মিনিট লাগে। এটা ডাটাবেস চালু করে, মাইগ্রেশন চালায়, তারপর অ্যাপ চালু করে।
3. <http://localhost:3000/sign-in> খুলুন। লগইন কোড দেখতে:
   ```sh
   docker compose logs -f app
   ```
   (ডেমো ডাটা লাগলে আগে `pnpm db:seed` চালাতে হবে, তাতে Node লাগে।)

> এই মোডে লগইন কুকি শুধু HTTPS বা `localhost`-এ কাজ করে (Mac-এর Safari-তে `localhost`-এও না-ও চলতে পারে; Chrome ব্যবহার করুন), তাই ফোন থেকে IP দিয়ে খুললে লগইন টিকবে না। ফোনে দেখতে অংশ ৪-এর `pnpm dev` পদ্ধতি ব্যবহার করুন।
> এটা শুধু দেখার জন্য। আসল সার্ভারে `deploy/compose.prod.yml` ব্যবহার হয় ([গাইড ৬](06-deployment.md))।

পরের ধাপ: [গাইড ৩: সেটিংস ও .env](03-configuration.md)
