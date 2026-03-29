# 單張圖 RapidOCR 輸出（每行一句文字），供 benchmark 呼叫
# 用法: python rapid_ocr_dump.py <png路徑>
import json
import sys

from rapidocr_onnxruntime import RapidOCR


def main() -> None:
    if len(sys.argv) < 2:
        print("usage: python rapid_ocr_dump.py <png>", file=sys.stderr)
        sys.exit(1)
    path = sys.argv[1]
    ocr = RapidOCR()
    result, _elapsed = ocr(path)
    lines = [x[1] for x in (result or []) if len(x) > 1]
    print(json.dumps({"text": "\n".join(lines)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
