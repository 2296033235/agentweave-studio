import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ToolError, type ToolDefinition } from '../types';

export const FS_READ_MAX_BYTES = 512 * 1024;
export const FS_WRITE_MAX_CHARS = 1024 * 1024;

function isWithin(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../');
}

async function realRoot(workspaceRoot: string): Promise<string> {
  if (!workspaceRoot || !workspaceRoot.trim()) {
    throw new ToolError('未配置本地文件沙箱目录（workspace_root），文件工具已禁用。请前往「设置 → 内置工具」配置一个本地目录后重试。');
  }
  try {
    const real = await fs.realpath(path.resolve(workspaceRoot));
    const st = await fs.stat(real);
    if (!st.isDirectory()) throw new Error('not dir');
    return real;
  } catch {
    throw new ToolError(`沙箱目录不存在或不可访问：${workspaceRoot}。请在「设置 → 内置工具」中重新配置。`);
  }
}

/**
 * 三重校验解析沙箱内路径：
 *  1) path.resolve(workspaceRoot, relativePath)
 *  2) path.relative 越界检查（杜绝 ../ 穿越）
 *  3) fs.realpath 校验目标文件或最近存在父目录的真实路径（杜绝符号链接逃逸）
 */
export async function resolveSandboxPath(workspaceRoot: string, relativePath: string, mode: 'read' | 'write'): Promise<{ root: string; target: string; rel: string }> {
  const root = await realRoot(workspaceRoot);
  if (!relativePath || relativePath.includes('\0')) throw new ToolError('文件路径不能为空或包含非法字符');
  const target = path.resolve(root, relativePath);
  if (!isWithin(root, target) || target === root) {
    throw new ToolError(`路径越界：禁止访问沙箱目录之外的路径（${relativePath}）`);
  }

  if (mode === 'read') {
    let real: string;
    try {
      real = await fs.realpath(target);
    } catch {
      throw new ToolError(`文件不存在：${path.relative(root, target)}`);
    }
    if (!isWithin(root, real)) throw new ToolError('路径越界：目标通过符号链接指向沙箱外部，已拒绝');
    return { root, target: real, rel: path.relative(root, real) };
  }

  // 写入：校验最近存在的祖先目录真实路径
  let probe = path.dirname(target);
  for (;;) {
    try {
      const realProbe = await fs.realpath(probe);
      if (!isWithin(root, realProbe)) throw new ToolError('路径越界：父目录通过符号链接指向沙箱外部，已拒绝');
      break;
    } catch (e) {
      if (e instanceof ToolError) throw e;
      const parent = path.dirname(probe);
      if (parent === probe) throw new ToolError('无法解析写入路径');
      probe = parent;
    }
  }
  // 目标已存在且为符号链接时，校验其真实指向
  try {
    const st = await fs.lstat(target);
    if (st.isSymbolicLink()) {
      const real = await fs.realpath(target).catch(() => '');
      if (!real || !isWithin(root, real)) throw new ToolError('路径越界：目标文件是指向沙箱外部的符号链接，已拒绝覆盖');
    } else if (st.isDirectory()) {
      throw new ToolError('目标路径是目录，无法写入');
    }
  } catch (e) {
    if (e instanceof ToolError) throw e;
    /* 不存在：允许创建 */
  }
  return { root, target, rel: path.relative(root, target) };
}

export const fsReadTool: ToolDefinition<{ path: string }> = {
  name: 'fs_read',
  description: '读取本地沙箱目录（workspace_root）内的文本文件。path 为相对沙箱根目录的路径。',
  inputSchema: z.object({ path: z.string().min(1).max(1000).describe('相对于沙箱根目录的文件路径') }),
  async execute(input, ctx) {
    const { target, rel } = await resolveSandboxPath(ctx.settings.workspaceRoot, input.path, 'read');
    const st = await fs.stat(target);
    if (!st.isFile()) throw new ToolError(`目标不是文件：${rel}`);
    if (st.size > FS_READ_MAX_BYTES) throw new ToolError(`文件 ${rel} 大小 ${st.size} 字节，超过 ${FS_READ_MAX_BYTES / 1024}KB 读取上限`);
    const content = await fs.readFile(target, 'utf8');
    return { path: rel.split(path.sep).join('/'), size: st.size, content };
  },
};

export const fsWriteTool: ToolDefinition<{ path: string; content: string; mode: 'overwrite' | 'append' }> = {
  name: 'fs_write',
  description: '写入文本文件到本地沙箱目录（workspace_root）内，自动创建所需子目录。path 为相对沙箱根目录的路径。',
  inputSchema: z.object({
    path: z.string().min(1).max(1000).describe('相对于沙箱根目录的文件路径'),
    content: z.string().max(FS_WRITE_MAX_CHARS).describe('要写入的文本内容'),
    mode: z.enum(['overwrite', 'append']).default('overwrite').describe('覆盖或追加'),
  }),
  async execute(input, ctx) {
    const { root, target, rel } = await resolveSandboxPath(ctx.settings.workspaceRoot, input.path, 'write');
    await fs.mkdir(path.dirname(target), { recursive: true });
    // 创建目录后再次校验父目录真实路径
    const realParent = await fs.realpath(path.dirname(target));
    if (!isWithin(root, realParent)) throw new ToolError('路径越界：写入目录逃逸出沙箱，已拒绝');
    if (input.mode === 'append') await fs.appendFile(target, input.content, 'utf8');
    else await fs.writeFile(target, input.content, 'utf8');
    return { path: rel.split(path.sep).join('/'), bytesWritten: Buffer.byteLength(input.content, 'utf8'), mode: input.mode };
  },
};
