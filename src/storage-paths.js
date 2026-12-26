import {isAbsolute, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const localData = fileURLToPath(new URL('../data', import.meta.url));

export function storagePaths(dataRoot = localData, owner = 'internal') {
  if (!isAbsolute(dataRoot)) throw Error('RECRUITMENT_DATA_DIR 必须是绝对路径');
  if (!/^[a-z0-9_-]{1,64}$/.test(owner)) throw Error('企业标识无效');
  const directory = owner === 'internal' ? resolve(dataRoot) : resolve(dataRoot, 'organizations', owner);
  return {owner,directory, database:resolve(directory, 'recruitment.sqlite'),
    resumes:resolve(directory, 'resumes'), model:resolve(directory, 'model.env')};
}

export const storedResumeName = name => typeof name === 'string' &&
  /^[a-f0-9-]{36}\.(pdf|docx|txt)$/.test(name);
