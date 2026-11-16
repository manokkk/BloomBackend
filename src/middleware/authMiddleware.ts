import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email?: string;
  };
}

const JWT_SECRET = process.env.JWT_SECRET || 'bloom-dev-local-jwt-secret-change-in-prod';

export function signSessionToken(payload: { id: string; email: string }): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
}

/**
 * Verifies Bearer token using backend-issued JWT.
 */
export async function authenticateSession(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Unauthorized: Missing or malformed Authorization Bearer header.',
    });
    return;
  }

  const token = authHeader.split(' ')[1];

  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { id: string; email?: string };
    req.user = { id: decoded.id, email: decoded.email };
    next();
    return;
  } catch {
    res.status(401).json({
      error: 'Unauthorized: Invalid or expired session token.',
    });
  }
}

