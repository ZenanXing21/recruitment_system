"""Local-only bounded PDF/DOCX text extraction. No network, macros or file unpacking."""
import json
import sys
import zipfile
import xml.etree.ElementTree as ET

MAX_TEXT = 100_000

def parse(path, kind):
    if kind == "pdf":
        from pypdf import PdfReader
        reader = PdfReader(path)
        if reader.is_encrypted:
            raise ValueError("加密 PDF 不支持，请提供解密文件或手工录入文本")
        if len(reader.pages) > 100:
            raise ValueError("PDF 页数超过 100 页限制")
        result = "\n".join(page.extract_text() or "" for page in reader.pages)
    elif kind == "docx":
        with zipfile.ZipFile(path) as archive:
            infos = archive.infolist()
            if len(infos) > 1500 or sum(i.file_size for i in infos) > 40 * 1024 * 1024:
                raise ValueError("DOCX 解压体积超过限制")
            info = archive.getinfo("word/document.xml")
            if info.file_size > 10 * 1024 * 1024:
                raise ValueError("DOCX 正文过大")
            root = ET.fromstring(archive.read(info))
            ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
            result = "\n".join("".join(n.text or "" for n in p.findall(".//w:t", ns)) for p in root.findall(".//w:p", ns))
    else:
        raise ValueError("不支持的文件类型")
    result = result.strip()
    if not result:
        raise ValueError("未提取到文字；尝试本地 OCR")
    if len(result) > MAX_TEXT:
        raise ValueError("简历文本超过 100000 字限制，请拆分或手工补全")
    return result

if __name__ == "__main__":
    try:
        print(json.dumps({"text": parse(sys.argv[1], sys.argv[2])}, ensure_ascii=True))
    except Exception as exc:
        print(json.dumps({"error": str(exc)[:400]}, ensure_ascii=True))
