import fs from 'node:fs';
import path from 'node:path';
import { Api } from 'telegram/tl/index.js';
import { CustomFile } from 'telegram/client/uploads.js';
import { Account } from '../models/db.js';

const AVATAR_PATH = path.resolve(process.cwd(), 'assets', 'afw.jpg');
const FIRST_NAME = 'James';
const LAST_NAME = 'Affiwise';
const USERNAME_PREFIX = 'james';
const USERNAME_RETRIES = 10;

function randomFiveDigitId() {
  // 10000..99999 (always 5 digits)
  return Math.floor(10000 + Math.random() * 90000);
}

async function generateUniqueUsername() {
  const existing = new Set(
    (await Account.find({ username: { $regex: new RegExp(`^${USERNAME_PREFIX}\\d{5}$`, 'i') } }, { username: 1 }).lean())
      .map((a) => String(a.username || '').toLowerCase())
  );

  for (let i = 0; i < USERNAME_RETRIES; i++) {
    const id = randomFiveDigitId();
    const candidate = `${USERNAME_PREFIX}${id}`;
    if (existing.has(candidate.toLowerCase())) continue;
    return candidate;
  }
  // Fallback: try a wider range if the tight range is exhausted locally.
  return `${USERNAME_PREFIX}${Math.floor(100000 + Math.random() * 900000)}`;
}

async function deleteExistingPhotos(client) {
  try {
    const result = await client.invoke(
      new Api.photos.GetUserPhotos({
        userId: new Api.InputUserSelf(),
        offset: 0,
        maxId: 0,
        limit: 100,
      })
    );
    const photos = result.photos || [];
    if (!photos.length) return 0;

    const inputPhotos = photos
      .filter((photo) => photo && photo.id != null && photo.accessHash != null)
      .map(
        (photo) =>
          new Api.InputPhoto({
            id: photo.id,
            accessHash: photo.accessHash,
            fileReference: photo.fileReference || Buffer.alloc(0),
          })
      );
    if (!inputPhotos.length) return 0;

    await client.invoke(new Api.photos.DeletePhotos({ id: inputPhotos }));
    return inputPhotos.length;
  } catch (error) {
    return 0;
  }
}

async function uploadAvatarPhoto(client) {
  if (!fs.existsSync(AVATAR_PATH)) {
    return { ok: false, error: 'avatar_missing' };
  }
  const buffer = fs.readFileSync(AVATAR_PATH);
  const file = new CustomFile(path.basename(AVATAR_PATH), buffer.length, '', buffer);
  const uploaded = await client.uploadFile({ file });
  await client.invoke(new Api.photos.UploadProfilePhoto({ file: uploaded }));
  return { ok: true };
}

async function setName(client) {
  await client.invoke(
    new Api.account.UpdateProfile({ firstName: FIRST_NAME, lastName: LAST_NAME })
  );
}

async function setUsername(client) {
  for (let i = 0; i < USERNAME_RETRIES; i++) {
    const username = await generateUniqueUsername();
    try {
      await client.invoke(new Api.account.UpdateUsername({ username }));
      return username;
    } catch (error) {
      const msg = String(error?.errorMessage || error?.message || '');
      // USERNAME_OCCUPIED or USERNAME_INVALID -> try another. Anything else, rethrow.
      if (msg.includes('USERNAME_OCCUPIED') || msg.includes('USERNAME_INVALID') || msg.includes('USERNAMES_UNAVAILABLE')) {
        continue;
      }
      throw error;
    }
  }
  return null;
}

export async function configureAccountProfile(client, { accountId = null } = {}) {
  const steps = { name: false, username: null, avatar: false, deletedPhotos: 0 };
  let fatalError = null;

  try {
    await setName(client);
    steps.name = true;
  } catch (error) {
    fatalError = fatalError || `name: ${error.message}`;
  }

  try {
    steps.username = await setUsername(client);
  } catch (error) {
    fatalError = fatalError || `username: ${error.message}`;
  }

  try {
    steps.deletedPhotos = await deleteExistingPhotos(client);
  } catch {
    /* ignore */
  }

  try {
    const avatarResult = await uploadAvatarPhoto(client);
    steps.avatar = avatarResult.ok;
    if (!avatarResult.ok) {
      fatalError = fatalError || `avatar: ${avatarResult.error}`;
    }
  } catch (error) {
    fatalError = fatalError || `avatar: ${error.message}`;
  }

  if (steps.username && accountId) {
    await Account.updateOne({ _id: accountId }, { $set: { username: steps.username } }).catch(() => {});
  }

  return { ...steps, error: fatalError };
}

export { AVATAR_PATH, FIRST_NAME, LAST_NAME, USERNAME_PREFIX };
