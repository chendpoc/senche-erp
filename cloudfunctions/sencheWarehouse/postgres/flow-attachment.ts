import { randomUUID } from "node:crypto";
import { fail } from "./flow-fields.mts";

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
  const isImage =
    (extension === "png" &&
      bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) ||
    (["jpg", "jpeg"].includes(extension) &&
      bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) ||
    (extension === "webp" &&
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP");
  const document =
    (extension === "pdf" && bytes.toString("ascii", 0, 5) === "%PDF-") ||
    (["xlsx", "docx"].includes(extension) &&
      bytes.subarray(0, 4).equals(Buffer.from("504b0304", "hex")));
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
