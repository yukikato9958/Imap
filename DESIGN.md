# DESIGN.md: Danke Mail

Dokumen ini adalah arah desain resmi Danke Mail, klien email IMAP dan SMTP.
Tujuannya supaya perubahan UI berikutnya punya pegangan yang sama, bukan
menebak identitas produk dari nol setiap kali.

## Identitas

- Nama produk selalu Danke Mail, di semua tema. Tema tidak pernah mengganti
  nama, logo, atau merek produk menjadi merek lain.
- Karakter: ramah dan sedikit kartun, tetapi alat kerja. Orang membuka
  aplikasi ini untuk membaca dan membalas email dengan cepat, jadi kejelasan
  daftar pesan dan isi email selalu menang atas dekorasi.
- Motif identitas: kuning komik sebagai aksen tunggal, biru untuk aksi utama,
  dan border tegas dengan bayangan keras hanya pada momen terpenting
  (tombol utama, hero login, kartu email terpilih, modal).
- Tema bawaan resmi adalah Cartoon Pop. Tema Terang Klasik, Gelap Klasik, dan
  Ikuti Sistem adalah varian identitas. Tema lain adalah variasi pilihan
  pengguna dan tidak mengubah identitas produk.

## Dials

- ENERGY: 2 dari 3. Berani pada aksen dan tombol utama, tenang pada
  permukaan baca.
- RHYTHM: 2 dari 3. Daftar email padat dan teratur, ruang lega hanya di
  sekitar isi email dan formulir login.
- MOTION: 1 dari 3. Gerak hanya untuk umpan balik keadaan (sinkronisasi,
  drawer, modal) dan selalu menghormati prefers-reduced-motion.

## Palet inti (Cartoon Pop)

- Primary: `#0B5FA5`, teks di atasnya putih. Dipakai untuk aksi utama,
  tautan, dan penanda fokus.
- Aksen kuning: `#FFF176` untuk permukaan terpilih dan hero, `#FFD600`
  hanya sebagai aksen kecil. Kuning tidak menjadi latar semua permukaan.
- Permukaan: latar `#FFFDF5`, kartu `#FFFFFF`, permukaan rendah `#FFFBEB`.
  Permukaan lain adalah netral hangat, bukan variasi kuning jenuh.
- Teks: `#1A1A1A` di atas permukaan terang. Teks pendukung `#333333`.
- Error: `#B91C1C`. Sukses: `#166534`.
- Semua pasangan teks tema wajib memenuhi kontras WCAG AA 4,5:1 untuk teks
  normal. Tema baru atau perubahan warna harus diuji sebelum dirilis.

## Tipografi

- Font tampilan: Fredoka, hanya untuk judul, nama merek, tombol, dan chip
  pada mode kartun. Alasannya: bentuknya yang membulat adalah ciri kartun
  Danke Mail tanpa mengorbankan keterbacaan isi email.
- Font teks: Plus Jakarta Sans untuk semua teks antarmuka dan isi.
- Monospace sistem (ui-monospace) hanya untuk host, port, dan nilai teknis
  sejenis, karena di situ lebar karakter tetap membantu memeriksa alamat
  server.
- Teks pendukung minimal 12,5px. Label bagian tidak memakai huruf kapital
  dengan letter-spacing lebar.

## Bentuk dan elevasi

- Skala radius: input 8px, kontrol 10px, kartu 14px, modal 16px.
  Bentuk pill hanya untuk chip filter dan badge kecil.
- Border tebal dan bayangan keras adalah penanda hierarki, bukan gaya semua
  komponen. Komponen biasa memakai border tipis dan spasi.
- Target sentuh semua kontrol minimal 44x44px.
- Layout: tiga pane di desktop, rel ikon pada lebar tablet 861 sampai
  1024px, satu pane dengan drawer di bawah 861px. Tidak ada overflow
  horizontal di lebar mana pun, termasuk isi email HTML dari pengirim:
  gambar dan tabel email dibatasi max-width 100 persen dan teks panjang
  membungkus.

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
