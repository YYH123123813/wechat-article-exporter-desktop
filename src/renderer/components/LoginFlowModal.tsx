import React from 'react';
import { Modal, Typography, Alert, Space } from 'antd';

const { Text } = Typography;

interface LoginFlowModalProps {
  open: boolean;
  qrDataUrl?: string | null;
  statusText?: string;
  onCancel?: () => void;
}

const LoginFlowModal: React.FC<LoginFlowModalProps> = ({ open, qrDataUrl, statusText, onCancel }) => {
  return (
    <Modal title="登录微信公众号" open={open} onCancel={onCancel} footer={null} centered>
      <Space direction="vertical" style={{ width: '100%' }} size="middle">
        <Alert
          type="info"
          showIcon
          message="请使用微信扫码登录公众号后台"
          description={statusText || '扫码后请在手机端确认登录。'}
        />
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          {qrDataUrl ? (
            <img src={qrDataUrl} alt="WeChat QR Code" style={{ width: 240, height: 240 }} />
          ) : (
            <Text type="secondary">正在生成二维码...</Text>
          )}
        </div>
      </Space>
    </Modal>
  );
};

export default LoginFlowModal;
