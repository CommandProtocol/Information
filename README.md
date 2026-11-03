# Campaign Codex — Local

Codex đọc nội dung từ Markdown và danh mục từ `data/lore-index.json`. Giao diện tái sử dụng trực tiếp `style.css` mẫu GM Toolkit; các style riêng của Codex nằm trong `css/lore.css`.

## Chạy local

Không mở `index.html` bằng `file://` vì trình duyệt chặn `fetch()` đọc các file dữ liệu.

### Cách 1 — Python
Mở terminal tại thư mục `campaign-codex`, chạy:

```bash
python -m http.server 8000
```

Sau đó truy cập http://localhost:8000

### Cách 2 — VS Code
Cài extension Live Server, click phải `index.html` → Open with Live Server.

## Thêm bài lore

1. Tạo file `.md` trong thư mục `content/`.
2. Thêm metadata của bài vào `data/lore-index.json`.
3. Refresh website.

Mỗi article cần có `id`, `title`, `file`, `tags`, `classification` và nằm trong `articles` của category tương ứng.

## Lưu ý
- Markdown renderer và Google Fonts hiện tải từ CDN, nên cần internet khi mở lần đầu.
- Website hiện là chế độ đọc. Chưa có Admin/editor.
- Nội dung ban đầu là các hồ sơ lore về Neural Architecture, Cyberpsychosis, Neural Modification và Dự Án Bạch Sa.
