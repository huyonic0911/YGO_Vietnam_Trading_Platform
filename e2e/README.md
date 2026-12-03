# E2E trình duyệt thật (Playwright trong Docker)
Cần dev đang chạy (`up -d core worker ws web` với `--profile tools`). Từ thư mục gốc repo:
```
mkdir -p e2e/shots && docker run --rm --network infra_default --ipc=host -v $PWD/e2e:/work -w /work mcr.microsoft.com/playwright:v1.49.1-jammy bash -c "npm i --silent playwright@1.49.1 && node auth-profile.js"
```
Ảnh chụp màn hình lưu ở `e2e/shots/`. Mỗi lần chạy tạo một người dùng mới.
