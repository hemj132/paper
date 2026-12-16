export class ApiError extends Error {
  status: number;
  code: string;
  details?: any;
  retryAfter?: number;
  constructor(status: number, code: string, message: string, details?: any, retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfter = retryAfter;
  }
}

export const err = {
  validation: (message = '字段缺失或格式错误', details?: any) => new ApiError(400, 'VALIDATION_ERROR', message, details),
  inviteInvalid: () => new ApiError(400, 'INVITE_INVALID', '邀请码无效或名额已用尽'),
  invalidPassword: () => new ApiError(400, 'INVALID_PASSWORD', '当前密码不正确'),
  folderCycle: () => new ApiError(400, 'FOLDER_CYCLE', '不能把文件夹移动到自己的子文件夹下'),
  unauthenticated: (message = '未登录或会话已失效') => new ApiError(401, 'UNAUTHENTICATED', message),
  invalidCredentials: () => new ApiError(401, 'INVALID_CREDENTIALS', '账号或密码不正确'),
  forbidden: (message = '无权限执行该操作') => new ApiError(403, 'FORBIDDEN', message),
  notFound: (message = '资源不存在') => new ApiError(404, 'NOT_FOUND', message),
  accountConflict: () => new ApiError(409, 'ACCOUNT_CONFLICT', '邮箱或用户名已被占用'),
  paperLocked: (message = '其下已有他人笔记', details?: any) => new ApiError(409, 'PAPER_LOCKED', message, details),
  importCommitted: () => new ApiError(409, 'IMPORT_COMMITTED', '该导入草稿已提交'),
  folderExists: (message = '同一层级下已存在同名文件夹') => new ApiError(409, 'FOLDER_EXISTS', message),
  gone: (message = '该存档已被删除') => new ApiError(410, 'TOMBSTONED', message),
  tooLarge: (message = '内容超出大小限制') => new ApiError(413, 'PAYLOAD_TOO_LARGE', message),
  rateLimited: (retryAfter: number) => new ApiError(429, 'RATE_LIMITED', '操作过于频繁，请稍后再试', undefined, retryAfter),
};
