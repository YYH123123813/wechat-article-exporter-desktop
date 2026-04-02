import React from 'react';
import { Button, Typography, Space } from 'antd';

const { Title, Paragraph } = Typography;

interface Props {
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '80vh',
          padding: 40,
          textAlign: 'center',
        }}>
          <div style={{
            width: 64, height: 64, borderRadius: 16,
            background: '#ff3b3014', display: 'flex',
            alignItems: 'center', justifyContent: 'center',
            fontSize: 28, marginBottom: 24,
          }}>
            ⚠️
          </div>
          <Title level={3}>界面发生异常</Title>
          <Paragraph type="secondary" style={{ maxWidth: 400 }}>
            应用遇到了意外错误。您可以尝试刷新界面或重启应用。
          </Paragraph>
          {this.state.error && (
            <Paragraph
              type="secondary"
              style={{ fontSize: 12, maxWidth: 500, wordBreak: 'break-all', marginBottom: 24 }}
            >
              {this.state.error.message}
            </Paragraph>
          )}
          <Space size="middle">
            <Button type="primary" onClick={this.handleReset}>
              刷新界面
            </Button>
            <Button onClick={() => window.location.reload()}>
              重启应用
            </Button>
          </Space>
        </div>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
