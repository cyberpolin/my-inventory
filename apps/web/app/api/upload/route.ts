import { v2 as cloudinary } from "cloudinary";
import { NextResponse } from "next/server";

const requiredEnv = [
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
] as const;

function getConfig() {
  for (const key of requiredEnv) {
    if (!process.env[key]) {
      throw new Error(`Missing env var: ${key}`);
    }
  }

  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });

  return {
    folder: process.env.CLOUDINARY_API_FOLDER || "myinv",
  };
}

export async function POST(request: Request) {
  try {
    const { file } = await request.json();

    if (!file || typeof file !== "string") {
      return NextResponse.json({ error: "Missing image payload" }, { status: 400 });
    }

    const config = getConfig();
    const result = await cloudinary.uploader.upload(file, {
      folder: config.folder,
      resource_type: "image",
    });

    return NextResponse.json({
      secureUrl: result.secure_url,
      publicId: result.public_id,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upload failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
