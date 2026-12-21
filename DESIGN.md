# DESIGN.md: Danke Mail

Dokumen ini adalah arah desain resmi Danke Mail, klien email IMAP dan SMTP.
Tujuannya supaya perubahan UI berikutnya punya pegangan yang sama dan sesuai
dengan produk yang benar-benar berjalan, bukan menebak identitas dari nol.

## Identitas

- Nama produk selalu Danke Mail. Logo pixel Danke Mail (`public/icon.svg`,
  cadangan `public/icon.png`) tampil di halaman login dan sebagai favicon
  serta ikon aplikasi. Logo tidak diganti placeholder huruf.
- Sidebar desktop tidak menampilkan nama atau logo. Di pojok kiri atas
  sidebar ada titik merah-kuning-hijau ala jendela macOS, atas pilihan
  pengguna. Titik itu dekorasi identitas, bukan tombol, dan tidak tampil
  di mobile.
- Karakter: bersih, padat, dan cepat dipindai, seperti aplikasi email yang
  dipakai setiap hari. Kejelasan daftar pesan dan isi email selalu menang
  atas dekorasi.
- Copy antarmuka berbahasa Indonesia, spesifik menyebut aksi dan hasilnya,
  tanpa tanda pisah panjang.

## Tema dan palet

Hanya ada dua tema, keduanya **kaca** (glass), dengan layout dan
komponen yang sama persis. Arahnya dari referensi pengguna: kapsul
kaca buram melayang, tombol aktif oval biru royal, permukaan tembus
cahaya
di atas gradasi halus.

- **Latar**: gradasi diagonal halus dengan sapuan cahaya lembut.
  Terang abu netral sangat muda `#E8E8EA` ke `#F7F7F8`, Gelap charcoal
  netral `#3E3F45` ke `#17181B` seperti referensi aplikasi keuangan
  pengguna. Bukan gradasi warna-warni.
- **Permukaan kaca**: sidebar, panel daftar, detail email, pencarian,
  chip filter, baris email, drawer, modal, toast, toolbar pill baca
  email, dan segmen Terang/Gelap memakai latar rgba tembus cahaya
  (`--surface`, `--surface-low`, `--surface-container`,
  `--surface-high`), `backdrop-filter: blur(18px) saturate(1.5)`,
  border 1px `--glass-border`, dan bayangan lembut `--glass-shadow`.
  Browser tanpa backdrop-filter memakai fallback `@supports` dengan
  permukaan lebih pekat supaya teks tetap terbaca.
- **Terang kaca**: permukaan putih tembus `rgba(255,255,255,.42-.86)`,
  teks `#171717`, teks pendukung `#55565B`, garis
  `rgba(0,0,0,.13)`, border kaca `rgba(255,255,255,.65)`.
- **Gelap kaca**: permukaan charcoal `rgba(34,35,37,.88)` sampai
  `rgba(48,49,51,.95)`, kartu `rgba(255,255,255,.08)`, teks
  `#F2F2F2`, teks pendukung `#A7A9B0`, garis
  `rgba(255,255,255,.13)` dan border kaca `rgba(255,255,255,.12)`.
  Warna diambil dari screenshot referensi pengguna.
- **Liquid glass**: semua permukaan utama punya kilau tepi inset di
  atas dan bawah; navigasi bawah mobile paling tembus, nyaris tanpa
  latar, supaya isi di belakangnya terlihat lewat kaca.
- Warna dan font mengikuti referensi aplikasi keuangan pengguna:
  aksen biru royal `#2456C8` di kedua tema (titik/bintang Gelap
  `#5B8DEF`), font Plus Jakarta Sans. Dipakai untuk aksi
  utama, chip filter aktif, titik belum dibaca, bintang aktif,
  lencana belum dibaca, dan penanda fokus.
- Blok email terpilih dan tombol navigasi aktif memakai aksen
  biru royal solid dengan teks putih nyaris penuh, termasuk cuplikan
  dan jam, supaya kontras teks minimal 4,5:1.
- Navigasi bawah mobile adalah liquid glass: kapsul dan tombol Tulis
  nyaris tanpa latar (alpha .04-.22), yang terlihat tepi kaca
  mengkilap, highlight inset, dan blur isi di belakangnya. Tombol
  aktif oval biru royal pekat dan Tulis kotak membulat biru muda
  pekat pisah di kanan kapsul, seperti referensi pengguna tanpa biru.
- Warna bahaya tetap hitam-putih, bukan merah. Token `--error` adalah
  `#111111` di Terang dan `#FAFAFA` di Gelap, selalu berpasangan dengan
  token `--on-error` yang dibalik (`#FFFFFF` di Terang, `#111111` di
  Gelap) untuk teks tombol Hapus. Setiap token latar wajib punya
  pasangan token teksnya dan diuji di kedua tema.
- Avatar pengirim memakai inisial pada kotak membulat 13px dari palet
  tetap warna redup seperti ikon kategori referensi yang lulus
  kontras teks putih.
- Isi email HTML dari pengirim tetap di iframe berlatar putih, karena
  warna teks email pengirim tidak bisa ditebak. Itu satu-satunya
  permukaan pekat yang disengaja.
- Semua pasangan teks wajib memenuhi kontras WCAG AA 4,5:1 untuk teks
  normal, termasuk keadaan terpilih, aktif, dan tombol destruktif.

## Tipografi

- Antarmuka memakai Plus Jakarta Sans seperti referensi pengguna,
  dimuat dari Google Fonts, dengan cadangan tumpukan font sistem
  (`-apple-system`, SF Pro Text, Segoe UI, system-ui, Roboto,
  sans-serif). Isi email HTML di iframe memakai Noto Sans, Noto Sans
  JP, dan Noto Sans SC supaya aksara Jepang dan China tetap tampil baik.
- Monospace sistem (ui-monospace) hanya untuk host, port, dan nilai teknis.
- Skala padat: teks dasar 15px, judul layar 20px desktop dan 18px mobile,
  pengirim 14,5px, subjek 14px, cuplikan 13px, teks pendukung minimal
  12px. Navigasi bawah mobile ikon saja tanpa label teks.
- Penekanan memakai bobot 500, judul dan keadaan belum dibaca memakai 700.
  Label bagian tidak memakai huruf kapital dengan letter-spacing lebar.

## Bentuk, kepadatan, dan target sentuh

- Skala radius: input dan kontrol 12px, baris email dan banner 16px,
  panel desktop 22px, modal 22px. Bentuk pill untuk pencarian, chip,
  tombol aksi utama, navigasi aktif, toolbar baca email, dan kapsul
  navigasi bawah mobile. Toolbar baca email adalah kapsul liquid
  glass transparan di atas, di bawah baris kembali/tema/bintang;
  kapsul navigasi bawah disembunyikan saat membaca email.
- Tanpa border tebal dan bayangan keras. Hierarki dibangun dengan
  permukaan kaca, spasi, garis tipis, dan aksen biru royal.
- Daftar email berupa panel kaca membulat 16px berjarak kecil antar
  baris, tetap rapat: avatar kotak membulat 38px, subjek dan cuplikan
  masing-masing satu baris dengan elipsis, titik belum dibaca dan
  bintang di baris subjek, tanda lampiran di bawah cuplikan. Email
  terpilih jadi blok biru royal solid membulat.
- Target sentuh semua kontrol minimal 44x44px, termasuk segmen
  Terang/Gelap, tombol sinkron lingkaran, chip filter, dan tombol hapus
  chip lampiran. Kepadatan dicapai dengan skala teks dan spasi rapat,
  bukan dengan mengecilkan target sentuh.
- Tidak ada overflow horizontal di lebar mana pun, termasuk 320px dan isi
  email HTML dari pengirim: gambar dan tabel email dibatasi max-width
  100 persen dan teks panjang membungkus.

## Navigasi dan layout

- Desktop tiga pane: sidebar akun dan folder, daftar email, isi email.
  Tablet 861 sampai 1024px sidebar jadi rel ikon. Di bawah 861px satu
  pane dengan drawer folder dari tombol menu.
- Sidebar berisi tombol Tulis, daftar akun, daftar folder, segmen
  Terang/Gelap, dan Keluar akun. Lencana angka belum dibaca tampil di
  folder Kotak Masuk dan akun aktif, dibatasi 99+, disembunyikan bila nol
  atau jumlahnya tidak diketahui. Angka yang salah lebih buruk daripada
  tidak ada angka, jadi lencana hanya tampil dari status IMAP yang
  berhasil dibaca atau penyesuaian lokal yang pasti.
- Navigasi bawah mobile berupa kapsul liquid glass melayang berisi
  Kotak Masuk (aktif oval biru royal lebih lebar, lencana 99+),
  Terkirim, Sampah, dan Akun, ikon saja tanpa label teks tetapi nama
  aksesibel dan tooltip tetap lengkap. Tulis adalah kotak membulat
  biru muda pekat pisah di kanan kapsul dan membuka formulir
  tulis dalam satu
  sentuh. Folder lain dibuka dari drawer. Daftar punya padding bawah cukup
  supaya email terakhir tidak tertutup kapsul. Navigasi bawah
  disembunyikan saat membaca email.
- Chip filter daftar: Semua, Belum, Bintang, Pilih, Lampiran, dengan Pilih
  tetap nempel sesudah Bintang. Pilih adalah mode aksi, bukan filter, jadi
  bentuknya beda: border putus-putus transparan, terisi biru royal
  saat aktif.
  Bar massal menyebut jumlah terpilih, cakupan Pilih semua yang tampil
  beserta jumlah barisnya, dan label aksi lengkap: Tandai dibaca, Tandai
  belum, Hapus.
- Daftar memakai tombol Muat lebih banyak email di akhir daftar, sekali
  tekan menambah 30 email tanpa melompatkan scroll, dengan keterangan
  jumlah yang sudah tampil. Ganti folder, pencarian, atau filter memulai
  daftar dari awal.

## Membaca email

- Toolbar baca email berupa pill melayang di bawah isi email: Balas,
  Balas semua, Teruskan, Arsip, Belum, Hapus. Balas tampil labelnya
  secara bawaan sebagai aksi utama. Tombol lain ikon saja dan labelnya
  melebar saat hover, fokus keyboard, atau ditekan, sementara label Balas
  menyusut. Semua tombol punya nama aksesibel lengkap dan terlihat
  sekaligus tanpa geser horizontal.
- Gambar eksternal dan pelacak diblokir secara bawaan dengan banner
  penjelasan dan tombol Tampilkan gambar.
- Lampiran email tampil sebagai daftar di bawah isi email: nama file,
  ukuran terbaca, dan tombol Unduh per file. Tidak ada pratinjau lampiran.
  Unduhan memakai sesi yang sama dan nama file yang disanitasi.
- Arsip, hapus, tandai dibaca, dan tandai belum bersifat optimistis dengan
  tombol Urungkan 5 detik. Hapus massal meminta konfirmasi yang menyebut
  jumlah email dan tujuan Sampah.

## Menulis email, lampiran, dan draf

- Formulir tulis adalah modal: Kepada, Cc/Bcc yang bisa dibuka, Subjek,
  Pesan, lampiran, lalu pengaturan pengiriman SMTP yang terlipat.
- Tombol Lampirkan menerima banyak file sekaligus. Setiap file jadi chip
  berisi nama, ukuran, dan tombol hapus, dengan total ukuran yang selalu
  terlihat. Batas disebut sebelum kirim: maksimal 10 file, total 10 MB.
  Melebihi batas ditolak dengan pesan jelas, di klien dan di server.
- Teruskan membawa lampiran asli sebagai chip yang bisa dihapus. Balas dan
  Balas semua tidak membawa lampiran.
- Tulisan tersimpan otomatis sebagai draf lokal di perangkat, per akun,
  termasuk mode Balas/Teruskan dan referensi lampiran asli. Status
  "Draf tersimpan HH.MM" tampil di kaki modal. Menutup modal tidak
  membuang tulisan, membuka Tulis memulihkan draf, kirim sukses menghapus
  draf, dan Buang draf adalah tombol eksplisit dengan Urungkan.
- File dari perangkat tidak ikut tersimpan di draf dan UI menyebut itu
  bila ada file lokal terlampir. Draf lokal bukan folder Draf IMAP dan
  tidak sinkron antar perangkat.
- Nama file dan tipe konten dari klien tidak dipercaya mentah-mentah:
  server menyanitasi keduanya, membatasi jumlah dan total ukuran hasil
  decode, dan tidak mencatat isi file ke log.

## Ikon dan gerak

- Satu sistem ikon: sprite SVG inline di awal body, gaya garis tunggal
  ketebalan 1,9px pada viewBox 24, ujung dan sudut membulat, tanpa isi
  kecuali bintang aktif dan titik palet. Ukuran 20px untuk tombol, 18px
  untuk baris padat, 40px untuk keadaan kosong. Warna ikon currentColor
  mengikuti tema. Ikon berdiri sendiri wajib punya nama aksesibel,
  ikonnya sendiri aria-hidden. Emoji dan glif teks tidak dipakai sebagai
  ikon.
- Gerak hanya untuk umpan balik keadaan: sinkronisasi berputar, drawer,
  modal, label toolbar melebar, dan bar waktu Urungkan. Semuanya
  menghormati prefers-reduced-motion.

## Aturan yang dipakai

- Filter antislop berlaku untuk UI, copy, dan komentar kode. Setiap teknik
  visual harus bisa menjawab: ini melayani apa. Bila jawabannya hanya
  terlihat modern, teknik itu tidak dipakai.
- Label status menyatakan keadaan sebenarnya. Indikator yang tidak berubah
  mengikuti keadaan tidak ditampilkan, termasuk lencana belum dibaca dan
  status draf.
- Keadaan kosong, memuat, dan error selalu ada, diumumkan ke teknologi
  bantu, dan error menawarkan aksi coba lagi yang nyata.
- Fokus keyboard selalu terlihat. Modal menahan fokus, bisa ditutup dengan
  Escape, dan mengembalikan fokus ke tombol pembuka.
- Perubahan tampilan ditunjukkan sebagai contoh gambar dulu sebelum
  diterapkan, pada skala padat yang sama dengan produk, dan fungsi tidak
  diubah tanpa diminta.
