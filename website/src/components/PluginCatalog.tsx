import React, { useState } from 'react';
import useBaseUrl from '@docusaurus/useBaseUrl';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import plugins from '@site/static/plugins/index.json';

import {
  offline,
  fetchSignedCatalog,
  fetchPackage,
  verifySource,
  fetchText,
} from '../../../plugin-sdk/market';
import type { RegistryEntry } from '../../../plugin-sdk/catalog';

import type { PackageEntry, SignedIndex } from '../../../plugin-sdk/signed';
type Entry = RegistryEntry | PackageEntry;
const samples = offline(plugins).rows;

export default function PluginCatalog() {
  const [query, setQuery] = useState('');
  const base = useBaseUrl('/plugins/');
  const zh = useDocusaurusContext().i18n.currentLocale === 'zh-CN';
  const [market, setMarket] = useState<SignedIndex>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);
  async function load(row?: Entry) {
    if (busy) return;
    setProgress(0);
    setBusy(row?.id ?? 'index');
    setError('');
    try {
      if (!row) {
        setMarket(await fetchSignedCatalog(market));
        return;
      }
      const source =
        market && 'size' in row
          ? await fetchPackage(market, row, setProgress)
          : await verifySource(row as RegistryEntry, await fetchText(row.url, base));
      const url = URL.createObjectURL(new Blob([source], { type: 'application/octet-stream' }));
      const link = document.createElement('a');
      link.download = row.url;
      link.href = url;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      setError(
        row
          ? zh
            ? '插件下载或校验失败，未保存文件。'
            : 'Could not download or verify this file.'
          : zh
            ? '官方索引获取或校验失败，已保留原列表。'
            : 'Could not fetch or verify the catalog. The previous list remains available.'
      );
    } finally {
      setBusy('');
    }
  }
  const items = (market?.entries ?? samples).filter((p) =>
    (p.name + ' ' + p.id).toLowerCase().includes(query.trim().toLowerCase())
  );
  const search = zh ? '搜索名称或标识' : 'Search by name or ID';
  return (
    <section>
      <div
        className="margin-bottom--sm"
        style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}
      >
        <span role="status" style={{ marginRight: 'auto' }}>
          {market
            ? zh
              ? '已验签索引 · GitHub'
              : 'Verified catalog · GitHub'
            : zh
              ? '内置示例'
              : 'Bundled examples'}
        </span>
        <button
          type="button"
          className="button button--outline button--primary"
          disabled={!!busy}
          onClick={() => void load()}
        >
          {busy === 'index'
            ? zh
              ? '刷新中…'
              : 'Refreshing…'
            : zh
              ? '刷新官方索引'
              : 'Refresh official catalog'}
        </button>
      </div>
      {error && (
        <p role="alert" className="alert alert--danger">
          {error}
        </p>
      )}
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={search}
        aria-label={search}
        style={{
          width: '100%',
          font: 'inherit',
          padding: '0.6rem 0.9rem',
          background: 'var(--ifm-background-surface-color)',
          color: 'inherit',
          border: '1px solid var(--ifm-color-emphasis-300)',
          borderRadius: '0.5rem',
        }}
      />
      {!items.length && <p>{zh ? '没有匹配的插件' : 'No results'}</p>}
      {items.map((p) => (
        <article className="card margin-vert--md" key={p.id}>
          <div className="card__body">
            <h3>
              {p.name} <small>v{p.version}</small>
            </h3>
            <p>
              {p.id} · {p.publisher === 'clipo' ? 'Clipo' : p.publisher} · API {p.apiVersion}
              {'size' in p &&
                ' · CLPX · ' +
                  (p.size < 1024 ? p.size + ' B' : (p.size / 1048576).toFixed(1) + ' MiB')}
            </p>
            <p>
              {zh ? '权限' : 'Permissions'} <code>{p.permissions.join(', ')}</code>
            </p>
            <details>
              <summary>SHA-256</summary>
              <code style={{ overflowWrap: 'anywhere' }}>{p.sha256}</code>
            </details>
          </div>
          <div className="card__footer">
            <button
              type="button"
              className="button button--primary"
              disabled={!!busy}
              onClick={() => void load(p)}
            >
              {busy === p.id && 'size' in p && progress < 100
                ? (zh ? '下载中 ' : 'Downloading ') + progress + '%'
                : busy === p.id
                  ? zh
                    ? '正在校验…'
                    : 'Verifying…'
                  : zh
                    ? '下载插件'
                    : 'Download plugin'}
            </button>
          </div>
        </article>
      ))}
    </section>
  );
}
