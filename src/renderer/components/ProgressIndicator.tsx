import React from 'react';
import { Progress, Typography, Space } from 'antd';

const { Text } = Typography;

interface ProgressIndicatorProps {
  current: number;
  total: number;
  message?: string;
}

const ProgressIndicator: React.FC<ProgressIndicatorProps> = ({ current, total, message }) => {
  const percent = total > 0 ? Math.round((current / total) * 100) : 0;

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Progress percent={percent} showInfo={false} />
      <Text type="secondary" style={{ fontSize: 12 }}>
        {message || ''} {current} / {total}
      </Text>
    </Space>
  );
};

export default ProgressIndicator;
