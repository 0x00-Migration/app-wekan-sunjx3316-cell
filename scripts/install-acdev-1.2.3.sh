#!/usr/bin/env bash
set -euo pipefail

base=https://dl.0x00.community/ces/acdev/ces-7
install_dir="$RUNNER_TEMP/wekan-acdev"
mkdir -p "$install_dir"
cd "$install_dir"
for asset in acdev-1.2.3-ces.7.tar.gz acdevrt-x86_64-unknown-linux-gnu.tar.zst acdevtools-x86_64-unknown-linux-gnu.tar.zst; do
  curl --fail --silent --show-error --location --retry 3 "$base/$asset" --output "$asset"
done

sha256sum --check <<'EOF'
afbd5b5a3ec7720a94258ac39de11b002268be9809058fe54e920761996da0b1  acdev-1.2.3-ces.7.tar.gz
d2289896d434eaabb2607c79d0cc9e5e296bd73b16cb7fc293958bb8ff576e88  acdevrt-x86_64-unknown-linux-gnu.tar.zst
74d056105dd6448d1de82d9cc051dac363fb4497daf6342bd7f288017643fea0  acdevtools-x86_64-unknown-linux-gnu.tar.zst
EOF

tar -xzf acdev-1.2.3-ces.7.tar.gz
mkdir -p acdev-1.2.3-ces.7/libexec
tar --zstd -xf acdevrt-x86_64-unknown-linux-gnu.tar.zst -C acdev-1.2.3-ces.7/libexec
tar --zstd -xf acdevtools-x86_64-unknown-linux-gnu.tar.zst -C acdev-1.2.3-ces.7/libexec
echo "$install_dir/acdev-1.2.3-ces.7/bin" >> "$GITHUB_PATH"
test -x "$install_dir/acdev-1.2.3-ces.7/libexec/acdev"
echo "ACDE_BINARY=$install_dir/acdev-1.2.3-ces.7/libexec/acdev" >> "$GITHUB_ENV"
