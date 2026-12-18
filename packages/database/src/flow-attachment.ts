import { randomUUID } from "node:crypto";
import { documentFormat, imageFormat } from "./image-format.ts";
import { fail } from "./flow-fields.ts";

export type AttachmentUpload = (path: string, data: Buffer) => Promise<string>;
export async function uploadFormAttachment(
  type: string,
  fileName: string,
  contentBase64: string,
  prefix: string,
  upload?: AttachmentUpload,
) {
  const bytes = Buffer.from(contentBase64, "base64");
  if (
    !bytes.length ||
    bytes.length > 2097152 ||
    bytes.toString("base64") !== contentBase64
  )
    fail("FILE_INVALID", "附件内容或大小无效");
  const extension = fileName.toLowerCase().split(".").pop() ?? "";
  const format = imageFormat(bytes);
  const isImage = (format === "jpg" || format === "png") && format === (extension === 'jpeg' ? 'jpg' : extension);
  const document = ["pdf", "doc", "docx", "xls", "xlsx"].includes(extension) &&
    documentFormat(bytes) === extension;
  if (!isImage && !(document && type === "file"))
    fail("FILE_INVALID", "不支持的附件格式");
  if (!upload) fail("FILE_UNAVAILABLE", "文件服务未配置", 409);
  const fileId = await upload(
    prefix + "/" + randomUUID() + "." + extension,
    bytes,
  );
  if (!fileId.startsWith("cloud://"))
    fail("FILE_UNAVAILABLE", "文件上传失败", 409);
  return { fileId, byteSize: bytes.length };
}
