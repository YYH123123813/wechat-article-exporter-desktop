import React from 'react';
import { ConfigProvider, theme } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import HomePage from './components/HomePage';
import ErrorBoundary from './components/ErrorBoundary';

const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <ConfigProvider
        locale={zhCN}
        theme={{
          algorithm: theme.defaultAlgorithm,
          token: {
            colorPrimary: '#3b82f6',
            borderRadius: 12,
            fontFamily: "'Plus Jakarta Sans', sans-serif",
          },
        }}
      >
        <div className="app-container">
          <HomePage />
        </div>
      </ConfigProvider>
    </ErrorBoundary>
  );
};

export default App;
