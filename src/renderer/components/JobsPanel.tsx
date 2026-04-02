import React, { useEffect, useState } from 'react';
import { Drawer, List, Typography, Progress, Badge, Tooltip, Button } from 'antd';
import { CloseOutlined, FolderOpenOutlined, LoadingOutlined } from '@ant-design/icons';
import './JobsPanel.css';

const { Text } = Typography;

interface JobsPanelProps {
  open: boolean;
  onClose: () => void;
}

const JobsPanel: React.FC<JobsPanelProps> = ({ open, onClose }) => {
  const [jobs, setJobs] = useState<any[]>([]);

  const fetchJobs = async () => {
    const res = await window.electronAPI?.listJobs();
    if (res?.success) setJobs(res.jobs || []);
  };

  useEffect(() => {
    if (open) fetchJobs();
    const timer = setInterval(() => { if (open) fetchJobs(); }, 1000);
    return () => clearInterval(timer);
  }, [open]);

  useEffect(() => {
    // Listen for progress updates even if panel is closed so we can show badges
    const offProgress = window.electronAPI?.onJobProgress?.((data) => {
      setJobs(prev => {
        const idx = prev.findIndex(j => j.id === data.jobId);
        if (idx === -1) {
          fetchJobs(); return prev;
        }
        const next = [...prev];
        next[idx] = { ...next[idx], progress: data };
        return next;
      });
    });

    const offComplete = window.electronAPI?.onJobComplete?.((data) => {
      setJobs(prev => {
        const idx = prev.findIndex(j => j.id === data.jobId);
        if (idx === -1) { fetchJobs(); return prev; }
        const next = [...prev];
        next[idx] = { ...next[idx], status: 'completed', result: data };
        return next;
      });
    });

    return () => { }; // if we had removeListener we'd use it, polling handles fallback
  }, []);

  const handleCancel = async (jobId: string) => {
    await window.electronAPI?.cancelJob(jobId);
    fetchJobs();
  };

  const handleOpenFolder = (path: string) => {
    window.electronAPI?.openFolder(path);
  }

  return (
    <Drawer title="后台下载任务" placement="right" onClose={onClose} open={open} width={400}>
      <List
        dataSource={jobs}
        renderItem={job => {
          const isRunning = job.status === 'running' || job.status === 'pending';
          let pct = 0;
          if (job.progress?.total > 0) {
            pct = Math.round((job.progress.current / job.progress.total) * 100);
          }

          return (
            <List.Item className="job-item">
              <div style={{ width: '100%' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <Text strong>{job.authorName}</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {job.status === 'pending' ? '等待中' :
                      job.status === 'running' ? '下载中' :
                        job.status === 'completed' ? '已完成' :
                          job.status === 'cancelled' ? '已取消' : '失败'}
                  </Text>
                </div>

                {isRunning && (
                  <>
                    <Progress
                      percent={job.progress?.stage === 'fetching' ? 100 : pct}
                      size="small"
                      status={job.status === 'pending' || job.progress?.stage === 'fetching' ? 'active' : 'normal'}
                      showInfo={job.progress?.stage !== 'fetching'}
                      strokeColor={job.progress?.stage === 'fetching' ? '#1890ff' : undefined}
                    />
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {job.progress?.stage === 'fetching'
                          ? `获取文章列表中...已发现 ${job.progress.current || 0} 篇`
                          : (job.progress?.message || '处理中...')}
                      </Text>
                      <Tooltip title="取消任务">
                        <Button type="text" danger size="small" icon={<CloseOutlined />} onClick={() => handleCancel(job.id)} />
                      </Tooltip>
                    </div>
                  </>
                )}

                {job.status === 'completed' && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, alignItems: 'center' }}>
                    <Text type="success" style={{ fontSize: 12 }}>下载完成 ({job.result?.stats?.downloaded} 篇)</Text>
                    <Button type="link" size="small" icon={<FolderOpenOutlined />} onClick={() => handleOpenFolder(job.result?.exportRootPath)}>
                      打开目录
                    </Button>
                  </div>
                )}

                {job.status === 'failed' && (
                  <Text type="danger" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>{job.error || '任务失败'}</Text>
                )}
              </div>
            </List.Item>
          );
        }}
      />
    </Drawer>
  );
};

export default JobsPanel;
