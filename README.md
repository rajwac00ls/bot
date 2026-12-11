# WhatsApp Bot

## Menjalankan bot

1. Gunakan Node.js 18 atau lebih baru dan Python 3.11+, lalu isi `ownerNumber` dan `phoneNumber` di `bot.js`.
2. Pasang dependensi Node.js dengan `npm install`.
3. Pasang FFmpeg di server untuk memproses video. Paket `youtube-dl-exec` mengunduh binary `yt-dlp` saat instalasi.
4. Untuk AI lokal, pasang Ollama, jalankan `ollama pull qwen2.5:1.5b`, lalu pastikan Ollama berjalan.
5. Jalankan `npm start` dan tautkan bot melalui kode pairing.

## Fitur

- `.daftar` untuk mendaftar; pemakaian command non-owner lainnya mensyaratkan pendaftaran. Akun baru mendapat 1.000 poin.
- `.profile` menampilkan nama, saldo, dan role: owner yang dikonfigurasi di `bot.js` sebagai Owner, pengguna lain sebagai Member.
- `.saldo`, `.daily`, dan `.kerja` untuk fitur ekonomi. Hadiah harian tersedia setiap 24 jam dan kerja setiap 1 jam.
- `.mtk` untuk pertandingan matematika di grup: dua pemain, pencarian lawan maksimal 60 detik, ronde 60 detik, hadiah 100 poin untuk jawaban benar pertama. Soal mencakup tambah, kurang, kali, dan bagi.
- `.tebakgambar` membuat teka-teki kata tentang hewan secara acak memakai AI lokal; jawaban benar mendapat 100 poin.
- `.gamble <poin>` untuk taruhan animasi melawan bandar. Owner dapat mengubah peluang pemain dengan `.setchance <1-99>`.
- `.casino` untuk membuka lobby taruhan kartu emoji; minimal 3 pemain. Pemain bergabung dengan `.casino gabung`, host memulai dengan `.casino mulai`, lalu tiap pemain memilih taruhan dan nomor kartu dengan `.casino bet <poin> <nomor>`. Jumlah kartu adalah jumlah pemain + 2; kartu pemenang memberi pembayaran total 2 kali taruhan, sedangkan kartu zonk membuat taruhan hangus.
- `.tantang @pemain <poin>` membuka taruhan antarpemain; setelah `.terima`, animasi spinner diputar sebelum pemenang diumumkan. Pemain yang ditantang dapat memakai `.tolak`.
- `.mabar` untuk game sosial grup dengan 4–10 pemain. Menu utama hanya menampilkan cara bergabung/memulai; setelah game dimulai, tiap pemain menerima instruksi sesuai role lewat chat pribadi. Impostor memilih target, dokter dapat menyelamatkan, sheriff memiliki satu tembakan, lalu voting privat mengungkap pilihan setelah ronde ditutup. Target perlu minimal 2 suara untuk dieliminasi; jika pilihan terbanyak adalah crew, impostor menang. Seri atau abstain tidak mengeliminasi pemain. Gunakan `.mulai` setelah minimal 4 pemain bergabung.
- `.afk [alasan]` mengaktifkan status AFK; status dihapus saat pengguna mengirim pesan lagi dan disebutkan saat ada yang menandainya di grup.
- `.topup` menampilkan status fitur yang akan datang. `.stop` hanya dapat dipakai owner untuk menghentikan bot tanpa reconnect otomatis.
- `.brat <kata kata emoji>` membuat stiker 512px bergaya Brat dengan latar putih dan teks hitam.
- `.rank [@user]` menampilkan rank leaderboard dan saldo. Tanpa mention, menampilkan rank pengirim.
- `.save <nama>` menyimpan foto, video, atau stiker hasil reply; `.sendthis <nama>` mengirimnya kembali sesuai tipe media.
- `.info` menampilkan info bot. `.info user` atau `.info @user` menampilkan nomor, negara, kota (jika tersedia), dan role akun terdaftar. Lokasi IP pengguna tidak dapat diakses melalui WhatsApp. `.info <nomor>` menampilkan metadata publik nomor telepon.
- `.ai <pertanyaan>` untuk tanya jawab gratis melalui Ollama lokal. Tidak memakai API key atau kuota provider; kapasitas bergantung pada server yang menjalankan model.
- `.yt <link>` dan `.tt <link>` untuk mengirim video dari YouTube atau TikTok. Unduhan dibatasi maksimal 64 MB dan waktu 2 menit.
- `.menu` untuk melihat command lain.

Atur `OLLAMA_URL` dan `OLLAMA_MODEL` jika alamat/model Ollama berbeda dari nilai default. Pertanyaan `.ai` dan pembuatan soal hewan diproses oleh Ollama yang kamu jalankan. Semua pengguna selain owner adalah Member dan dapat memakai fitur non-owner setelah `.daftar`; command owner tetap khusus nomor `ownerNumber` di `bot.js`. Gunakan pengunduh hanya untuk video yang kamu miliki atau berhak mengunduhnya. Data registrasi dan saldo disimpan lokal di `users.json`; peluang kasino disimpan di `settings.json`.
