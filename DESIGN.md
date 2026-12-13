# DESIGN.md: Danke Mail

Dokumen ini adalah arah desain resmi Danke Mail, klien email IMAP dan SMTP.
Tujuannya supaya perubahan UI berikutnya punya pegangan yang sama, bukan
menebak identitas produk dari nol setiap kali.

## Identitas

- Nama produk selalu Danke Mail, di semua tema. Tema tidak pernah mengganti
  nama, logo, atau merek produk menjadi merek lain. Logo yang dipakai adalah
  logo lama Danke Mail (`public/icon.png`), tidak diganti placeholder huruf.
- Karakter: bersih, padat, dan cepat dipindai, seperti aplikasi email yang
  dipakai setiap hari. Kejelasan daftar pesan dan isi email selalu menang
  atas dekorasi.
- Motif identitas: ungu pekat sebagai aksen tunggal, permukaan putih bersih,
  lavender lembut untuk pencarian, keadaan aktif, dan baris belum dibaca.
- Tema bawaan resmi adalah Ungu Danke. Terang Klasik, Gelap Klasik, dan
  Ikuti Sistem adalah varian identitas. Tema lain adalah variasi palet
  pilihan pengguna dengan layout yang sama persis, bukan layout berbeda.

## Dials

- ENERGY: 2 dari 3. Ungu berani pada aksi utama dan keadaan aktif, tenang
  pada permukaan baca.
- RHYTHM: 2 dari 3. Daftar email padat dan teratur, ruang lega hanya di
  sekitar isi email dan formulir login.
- MOTION: 1 dari 3. Gerak hanya untuk umpan balik keadaan (sinkronisasi,
  drawer, modal) dan selalu menghormati prefers-reduced-motion.

## Palet inti (Ungu Danke)

- Primary: `#6001D2`, teks di atasnya putih. Dipakai untuk aksi utama,
  chip filter aktif, titik belum dibaca, bintang aktif, dan penanda fokus.
- Lavender: `#F5F0FF` untuk permukaan rendah (pencarian pill, baris belum
  dibaca, sidebar), `#EFE7FF` untuk wadah primary (navigasi aktif, email
  terpilih, banner gambar eksternal). Lavender tidak menjadi latar semua
  permukaan.
- Permukaan: latar dan kartu `#FFFFFF`. Garis pemisah `#E4E4EA`.
- Teks: `#1D1D1F` di atas permukaan terang. Teks pendukung `#5B5B66`.
- Error: `#B3261E`. Sukses: `#166534`.
- Avatar pengirim memakai lingkaran berwarna per pengirim dari palet tetap
  yang lulus kontras teks putih di atasnya, atau logo domain pengirim
  sesuai aturan logo pengirim di bawah.
- Semua pasangan teks tema wajib memenuhi kontras WCAG AA 4,5:1 untuk teks
  normal, termasuk teks pendukung di atas wadah primary dan permukaan
  rendah. Tema baru atau perubahan warna harus diuji sebelum dirilis.
- Palet tema variasi dijaga tidak jenuh berlebihan: satu warna utama yang
  jelas, wadah berwarna muda, permukaan netral, dan nama tema yang
  menjelaskan warnanya dalam Bahasa Indonesia.

## Tipografi

- Satu keluarga font: Roboto untuk semua teks antarmuka dan isi, dipilih
  pengguna meniru rasa aplikasi email Android pada screenshot referensinya.
  Hanya bobot 400, 500, dan 700 yang dimuat dari Google Fonts. Penekanan
  memakai 500, judul dan keadaan belum dibaca memakai 700.
- Tumpukan cadangan: Roboto, Noto Sans, Noto Sans JP, Noto Sans SC,
  system-ui, lalu sans-serif. Cadangan Noto menjaga subjek dan isi email
  berbahasa Jepang atau China tetap tampil baik karena Roboto tidak memuat
  aksara tersebut.
- Monospace sistem (ui-monospace) hanya untuk host, port, dan nilai teknis
  sejenis, karena di situ lebar karakter tetap membantu memeriksa alamat
  server.
- Skala padat: teks dasar 15px, judul layar 20px, pengirim dan subjek
  sekitar 14 sampai 14,5px, teks pendukung minimal 12,5px. Label toolbar
  baca email 10,5px di bawah ikon, dengan nama aksesibel lengkap.
- Label bagian tidak memakai huruf kapital dengan letter-spacing lebar.

## Bentuk dan elevasi

- Skala radius: input 10px, kontrol 10px, kartu dan banner 14px, modal
  18px. Bentuk pill hanya untuk pencarian, chip filter, tombol aksi utama,
  navigasi aktif, dan tombol Tulis melayang.
- Tanpa border tebal dan bayangan keras. Hierarki dibangun dengan spasi,
  garis pemisah tipis, dan satu aksen ungu.
- Daftar email tanpa kartu: baris rapat dipisah garis tipis, avatar
  lingkaran 38px, subjek satu baris dengan elipsis, bintang dan titik
  belum dibaca di baris subjek. Minimal lima email terlihat di layar
  mobile 390x844.
- Toolbar baca email berupa baris ikon ringkas dengan label kecil:
  Kembali, Balas, Semua, Teruskan, Arsip, Belum, Hapus. Semuanya terlihat
  sekaligus di mobile, tanpa geser horizontal. Balas menonjol dengan aksen
  primary, Hapus berwarna error.
- Di mobile ada navigasi bawah (Kotak Masuk, Terkirim, Draf, Lainnya) dan
  tombol Tulis melayang di atas pagination. Keduanya memakai fungsi folder
  dan tulis yang sama dengan drawer, dan disembunyikan saat membaca email.
- Target sentuh semua kontrol minimal 44x44px.
- Layout: tiga pane di desktop, rel ikon pada lebar tablet 861 sampai
  1024px, satu pane dengan drawer di bawah 861px. Di browser mobile
  dengan viewport pendek (display-mode browser, tinggi maksimal 820px)
  kerangka dirapatkan: tanpa padding atas paksa, header dan pencarian
  ringkas, tombol folder pencarian sejajar kotak pencarian, pagination
  dan navigasi bawah lebih pendek, supaya daftar email mulai lebih
  tinggi. Mode standalone/PWA tidak dirapatkan karena tampilannya sudah
  pas di layar penuh. Tidak ada overflow
  horizontal di lebar mana pun, termasuk isi email HTML dari pengirim:
  gambar dan tabel email dibatasi max-width 100 persen dan teks panjang
  membungkus.

## Ikon

- Satu sistem ikon untuk seluruh antarmuka: sprite SVG inline di awal
  body, digambar sendiri mengikuti bentuk ikon email yang umum dikenali
  (balas, teruskan, arsip, bintang, lampiran, folder). Alasannya: ikon
  harus relevan dengan aksinya dan terbaca sekilas, bukan dekorasi.
- Gaya garis tunggal: ketebalan 1,9px pada viewBox 24, ujung dan sudut
  membulat, tanpa isi kecuali bintang aktif dan titik palet. Ukuran
  seragam per konteks: 20px untuk tombol ikon dan toolbar, 18px untuk
  baris padat (navigasi, folder, pencarian, lampiran), 40px untuk
  keadaan kosong. Ceklis pilihan aktif adalah lencana lingkaran primary
  20px dengan ceklis putih, supaya keadaan aktif terbaca dari bentuk,
  bukan warna saja.
- Warna ikon selalu currentColor mengikuti tema. Ikon berdiri sendiri
  wajib punya nama aksesibel, ikonnya sendiri aria-hidden. Glif teks
  (ceklis, silang, panah, segitiga) dan emoji tidak dipakai sebagai
  ikon, karena bentuknya berubah mengikuti font perangkat.
- Tombol muat ulang memakai satu busur panah yang berputar saat
  sinkronisasi, berhenti berputar pada prefers-reduced-motion.

## Logo pengirim

- Avatar pengirim layanan atau perusahaan boleh menampilkan logo domain
  pengirim di lingkaran avatar yang sama ukurannya, di daftar email, hasil
  pencarian, dan halaman baca email. Tujuannya membantu mengenali pengirim
  sekilas. Logo tidak pernah dianggap bukti pengirim asli.
- Logo diambil dari layanan ikon favicon DuckDuckGo berdasarkan domain
  utama pengirim saja, misalnya subdomain layanan memakai domain utamanya
  termasuk pola amazon.co.jp dan amazon.co.uk. Alamat email lengkap tidak
  dikirim. Permintaan ikon memakai referrerpolicy no-referrer, dimuat
  malas, dan hasil berhasil, kecil, atau gagal diingat selama sesi saja
  per domain kandidat supaya rantai cadangan tidak diminta berulang dan
  kegagalan satu domain tidak mengunci kandidat berikutnya. Daftar domain
  pengirim tidak disimpan ke penyimpanan lokal.
- Bila ikon domain regional gagal atau hanya kecil, domain induk mereknya
  dicoba sebagai cadangan, misalnya amazon.co.jp jatuh ke amazon.com,
  shopee.co.id ke shopee.com, dan paypal.de ke paypal.com. Layanan ikon
  umumnya mengembalikan favicon 16px, jadi ikon 16px tetap diterima dan
  ditampilkan lebih kecil di tengah lingkaran supaya tidak pecah, bukan
  ditolak mentah-mentah. Ikon yang lebih besar dari kandidat mana pun
  selalu didahulukan, dan ikon kecil hanya menjadi pilihan terakhir
  sebelum inisial.
- Domain email umum dan ISP perorangan, misalnya Gmail, Yahoo, Outlook,
  iCloud, Proton, dan sejenisnya, tetap memakai avatar inisial berwarna,
  karena logo yang tersedia adalah logo penyedia kotak surat, bukan
  identitas orangnya. Inisial juga menjadi fallback bila semua kandidat
  logo gagal dimuat atau ikonnya di bawah 16px, atau fitur dimatikan. Ukuran
  avatar tidak berubah dalam keadaan apa pun, jadi daftar tidak melompat.
- Logo duduk di lingkaran putih netral berborder tipis supaya terbaca di
  tema terang dan gelap. Gambar logo bersifat dekoratif di samping nama
  pengirim, jadi alt kosong dan disembunyikan dari teknologi bantu.
- Pengaturan "Tampilkan logo pengirim" ada di drawer dekat pilihan tema,
  bukan sebagai baris di daftar email, supaya daftar tetap bersih. Bawaan
  aktif, pilihan pengguna tersimpan, dan mengubahnya langsung berlaku
  tanpa memuat ulang halaman.

## Tema

- Daftar tema final: Ungu Danke (bawaan), Terang Klasik, Gelap Klasik,
  Ikuti Sistem, Kartun Pop, Sakura Pastel, Toska Retro, Hutan Tenang,
  Neon Malam, Hitam Putih, Biru Malam, Ungu Gelap, Biru Laut, Senja Jogja,
  Matcha, Sakura Malam, Hujan Kota, Kertas Sepia, Oranye Pelabuhan.
- Semua tema memakai layout, skala, dan komponen yang sama. Yang berubah
  hanya palet. Tidak ada tema yang meniru nama atau merek produk lain.
- Ungu Danke adalah tema bawaan untuk pengguna baru. Migrasi v2
  (penanda `danke_theme_ungu_default_v2`) memindahkan semua pengguna lama
  ke Ungu Danke sekali pada kunjungan pertama setelah pembaruan, apa pun
  tema tersimpan sebelumnya, termasuk Kartun Pop dan tema gelap. Setelah
  migrasi itu, pilihan tema eksplisit pengguna dihormati dan tidak dipaksa
  balik, termasuk bila pengguna memilih kembali Kartun Pop. Semua tema
  tetap tersedia untuk dipilih. Nilai lama AMAZON tetap dimigrasi ke
  Oranye Pelabuhan bila dipilih atau tersimpan sesudah migrasi v2.

## Aturan yang dipakai

- Filter antislop berlaku untuk UI, copy, dan komentar kode. Arah desain
  datang dari dokumen ini, antislop menolak teknik tanpa tujuan.
- Setiap teknik visual harus bisa menjawab: ini melayani apa. Bila jawabannya
  hanya terlihat modern, teknik itu tidak dipakai.
- Label status harus menyatakan keadaan sebenarnya. Indikator yang tidak
  berubah mengikuti keadaan tidak ditampilkan.
- Ikon harus relevan dengan aksinya dan punya nama aksesibel bila berdiri
  sendiri. Emoji tidak dipakai sebagai penanda fungsi.
- Copy antarmuka berbahasa Indonesia, spesifik menyebut aksi dan hasilnya,
  tanpa tanda pisah panjang.
- Keadaan kosong, memuat, dan error selalu ada, diumumkan ke teknologi
  bantu, dan error menawarkan aksi coba lagi yang nyata.
- Fokus keyboard selalu terlihat. Modal menahan fokus, bisa ditutup dengan
  Escape, dan mengembalikan fokus ke tombol pembuka.
