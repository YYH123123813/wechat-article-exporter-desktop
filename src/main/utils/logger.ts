import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import * as os from 'os';

export enum LogLevel {
  INFO = 'INFO',
  WARN = 'WARN',
  ERROR = 'ERROR',
  DEBUG = 'DEBUG',
}

export class Logger {
  private logFile: string | null = null;
  private isDevelopment: boolean;
  private initialized: boolean = false;

  constructor() {
    this.isDevelopment = process.env.NODE_ENV === 'development';
  }

  private ensureInitialized(): void {
    if (this.initialized) return;
    
    try {
      // Use user's home directory for logs
      const userDataPath = app?.getPath?.('userData') || path.join(os.homedir(), '.wechat-exporter');
      const logDir = path.join(userDataPath, 'logs');
      
      // Create logs directory if it doesn't exist
      if (!fs.existsSync(logDir)) {
        fs.mkdirSync(logDir, { recursive: true });
      }

      // Create log file with timestamp
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('T')[0];
      this.logFile = path.join(logDir, `app-${timestamp}.log`);
      this.initialized = true;
    } catch (error) {
      // Fallback: just use console logging
      console.error('Logger initialization failed:', error);
      this.initialized = true;
    }
  }

  private formatMessage(level: LogLevel, message: string, data?: any): string {
    const timestamp = new Date().toISOString();
    const dataStr = data ? `\n${JSON.stringify(data, null, 2)}` : '';
    return `[${timestamp}] [${level}] ${message}${dataStr}\n`;
  }

  private writeLog(level: LogLevel, message: string, data?: any): void {
    this.ensureInitialized();
    const formattedMessage = this.formatMessage(level, message, data);
    
    // Write to file if available
    if (this.logFile) {
      try {
        fs.appendFileSync(this.logFile, formattedMessage);
      } catch (error) {
        // Silently fail - console will still work
      }
    }

    // Always log to console
    const consoleFn = {
      [LogLevel.INFO]: console.log,
      [LogLevel.WARN]: console.warn,
      [LogLevel.ERROR]: console.error,
      [LogLevel.DEBUG]: console.debug,
    }[level];
    
    consoleFn(formattedMessage);
  }

  info(message: string, data?: any): void {
    this.writeLog(LogLevel.INFO, message, data);
  }

  warn(message: string, data?: any): void {
    this.writeLog(LogLevel.WARN, message, data);
  }

  error(message: string, data?: any): void {
    this.writeLog(LogLevel.ERROR, message, data);
  }

  debug(message: string, data?: any): void {
    this.writeLog(LogLevel.DEBUG, message, data);
  }
}

// Export singleton instance
export const logger = new Logger();
