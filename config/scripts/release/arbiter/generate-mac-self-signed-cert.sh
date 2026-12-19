#!/usr/bin/env bash
set -euo pipefail

OUT_DIR="${HOME}/.config/arbiter-orca/signing"
CN="Arbiter Orca Code Signing"
DAYS="3650"
FORCE=0

usage() {
  cat <<USAGE
用法: $0 [--out-dir <目录>] [--cn <通用名>] [--days <天数>] [--force]

生成用于 macOS 固定自签名代码签名的证书与 .p12 文件（默认输出到 ~/.config/arbiter-orca/signing）。
选项:
  --out-dir <dir>   输出目录（默认: ${HOME}/.config/arbiter-orca/signing）
  --cn <name>       证书 Common Name（默认: Arbiter Orca Code Signing）
  --days <days>     有效天数（默认: 3650）
  --force           允许覆盖已存在的 arbiter-orca-codesign.p12（会导致历史系统授权与钥匙串 ACL 失效）
  -h, --help        显示帮助
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out-dir)
      if [[ $# -lt 2 ]]; then
        echo "错误: --out-dir 缺少参数" >&2
        exit 1
      fi
      OUT_DIR="$2"
      shift 2
      ;;
    --cn)
      if [[ $# -lt 2 ]]; then
        echo "错误: --cn 缺少参数" >&2
        exit 1
      fi
      CN="$2"
      shift 2
      ;;
    --days)
      if [[ $# -lt 2 ]]; then
        echo "错误: --days 缺少参数" >&2
        exit 1
      fi
      DAYS="$2"
      shift 2
      ;;
    --force)
      FORCE=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "错误: 未知参数 '$1'" >&2
      usage >&2
      exit 1
      ;;
  esac
done

case "${CN}" in
  "Developer ID Application:"*|"Developer ID Installer:"*|"3rd Party Mac Developer"*|"Apple Development:"*|"Apple Distribution:"*|"Mac Developer:"*)
    echo "错误: 证书 CN 不能使用 Apple 保留前缀 '${CN}'" >&2
    exit 1
    ;;
esac

if [[ -z "${CN}" || "${CN}" == *$'\n'* || "${CN}" == *$'\r'* ]]; then
  echo "错误: 证书 CN 不能为空或包含换行" >&2
  exit 1
fi

if ! [[ "${DAYS}" =~ ^[0-9]+$ ]] || [[ "${DAYS}" -lt 1 ]]; then
  echo "错误: --days 必须为正整数，当前为 '${DAYS}'" >&2
  exit 1
fi

if [[ -x /usr/bin/openssl ]]; then
  OPENSSL_BIN="/usr/bin/openssl"
elif command -v openssl >/dev/null 2>&1; then
  OPENSSL_BIN="$(command -v openssl)"
else
  echo "错误: 未找到 openssl" >&2
  exit 1
fi

CER_PATH="${OUT_DIR}/arbiter-orca-codesign.cer"
P12_PATH="${OUT_DIR}/arbiter-orca-codesign.p12"
P12_B64_PATH="${OUT_DIR}/arbiter-orca-codesign.p12.base64"
PASS_PATH="${OUT_DIR}/arbiter-orca-codesign.password"

if [[ -e "${P12_PATH}" && "${FORCE}" != "1" ]]; then
  echo "错误: 已存在证书文件 ${P12_PATH}；如需覆盖请显式传入 --force（注意会导致历史授权失效）。" >&2
  exit 1
fi

mkdir -p "${OUT_DIR}"
chmod 700 "${OUT_DIR}"

TMP_DIR="$(mktemp -d "${OUT_DIR}/.tmp-cert.XXXXXX")"
chmod 700 "${TMP_DIR}"
cleanup() {
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

OPENSSL_CNF="${TMP_DIR}/openssl.cnf"
KEY_PATH="${TMP_DIR}/key.pem"

cat > "${OPENSSL_CNF}" <<CNF
[req]
distinguished_name = dn
x509_extensions = v3_ext
prompt = no

[dn]
CN = ${CN}

[v3_ext]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
CNF

P12_PASSWORD="$("${OPENSSL_BIN}" rand -hex 24)"

"${OPENSSL_BIN}" req -x509 -newkey rsa:2048 -nodes \
  -keyout "${KEY_PATH}" \
  -out "${CER_PATH}" \
  -days "${DAYS}" \
  -config "${OPENSSL_CNF}"

PKCS12_ARGS=(-export -inkey "${KEY_PATH}" -in "${CER_PATH}" -out "${P12_PATH}" -passout "pass:${P12_PASSWORD}" -name "${CN}")
if "${OPENSSL_BIN}" version | grep -q '^OpenSSL 3\.'; then
  # macOS security import 依赖传统 PKCS#12 加密算法
  PKCS12_ARGS=(-legacy "${PKCS12_ARGS[@]}")
fi
"${OPENSSL_BIN}" pkcs12 "${PKCS12_ARGS[@]}"

rm -f "${KEY_PATH}"
printf '%s' "${P12_PASSWORD}" > "${PASS_PATH}"
base64 < "${P12_PATH}" | tr -d '\n\r ' > "${P12_B64_PATH}"
chmod 600 "${CER_PATH}" "${P12_PATH}" "${P12_B64_PATH}" "${PASS_PATH}"

SHA1="$("${OPENSSL_BIN}" x509 -in "${CER_PATH}" -noout -fingerprint -sha1 | sed 's/^.*=//; s/://g')"

cat <<INFO
已生成固定自签名代码签名证书：
  CN:      ${CN}
  SHA-1:   ${SHA1}
  CER:     ${CER_PATH}
  P12:     ${P12_PATH}
  Base64:  ${P12_B64_PATH}
  密码:    ${PASS_PATH}

1. 在本机信任该证书（只需执行一次）：
   sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "${CER_PATH}"

2. 配置 GitHub Secrets（zzhao5726/arbiter-orca）：
   gh secret set APPLE_CERTIFICATE_P12_BASE64 -R zzhao5726/arbiter-orca < "${P12_B64_PATH}"
   gh secret set APPLE_CERTIFICATE_PASSWORD -R zzhao5726/arbiter-orca < "${PASS_PATH}"
   gh secret set APPLE_CODESIGN_IDENTITY -R zzhao5726/arbiter-orca --body "${CN}"

提示：请妥善备份 ${OUT_DIR}，切勿提交私钥或 .p12 到 Git 仓库。
INFO
