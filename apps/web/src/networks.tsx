import { useEffect, useRef, useState } from 'react';
import { Plus, Wifi } from 'lucide-react';
import { canonicalCidr, matchNetwork, needsAdditionalRange } from '../../../packages/shared/network';
import type { Network, NetworkIpPreview, NetworkPageData } from '../../../packages/types';
import { deleteButton, EditSection, editButton, textField } from './admin-controls';
import { errorText, type Client } from './client';
import { asText, Badge, dd, hm, type ModalContent, Notice, PageTitle, Table } from './ui';

export function Networks({ client, data, open, notify }: {
  client: Client; data: NetworkPageData; open(content: ModalContent): void; notify(message: string, error?: boolean): void;
}) {
  const [probe, setProbe] = useState<{ snapshot: NetworkPageData; ip: string | null; match: Network | null }>();
  const [checking, setChecking] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const current = probe?.snapshot === data ? probe : { ip: data.sourceIp, match: matchNetwork(data.sourceIp, data.networks) };
  const currentCidr = current.ip && canonicalCidr(current.ip, 64);
  const actors = new Map(data.actors.map(actor => [actor.id, actor.name]));
  const groups = new Map<string, Network[]>();
  for (const row of data.networks) {
    const group = groups.get(row.name) ?? [];
    group.push(row);
    groups.set(row.name, group);
  }
  const change = (network?: Network, useCurrent = false, groupName?: string) => open({
    title: network ? 'Chỉnh sửa mạng' : useCurrent ? 'Đăng ký mạng hiện tại' : 'Thêm mạng làm việc',
    note: useCurrent ? 'Dải dự kiến ' + currentCidr + '. Hãy dùng kết nối bạn muốn cho phép. Máy chủ kiểm tra lại IP qua Cloudflare khi lưu.'
      : 'IPv6 nhập riêng chỉ cho phép một IP (/128). Nhập rõ /64 nếu muốn duyệt cả dải. Mỗi dòng được duyệt riêng.',
    fields: [textField('name', 'Tên mạng', network?.name ?? groupName),
      ...(!useCurrent ? [textField('cidr', 'IP hoặc CIDR', network?.cidr)] : []),
      { name: 'enabled', label: 'Cho phép chấm công từ mạng này', type: 'checkbox', value: network?.enabled ?? true }],
    run: async form => {
      const input = { name: asText(form, 'name'), cidr: useCurrent ? '' : asText(form, 'cidr'), enabled: form.has('enabled'),
        expectedCidr: useCurrent ? currentCidr || undefined : undefined, expectedUpdatedAt: network?.updatedAt };
      await client.call('/admin/networks' + (network ? '/' + network.id : ''), network ? 'PUT' : 'POST', input);
    },
  });
  const remove = (network: Network) => open({
    title: 'Xóa mạng làm việc', submit: 'Xóa mạng', danger: true, fields: [],
    note: 'Xóa ' + network.name + ' (' + network.cidr + ') khỏi danh sách mạng được phép chấm công.',
    run: async () => { await client.call('/admin/networks/' + network.id, 'DELETE'); },
  });
  async function test() {
    setChecking(true);
    try {
      const result = await client.call<{ ip: string | null; match: Network | null }>('/admin/network/test');
      if (mounted.current) {
        setProbe({ snapshot: data, ...result });
        notify(result.match ? 'Kết nối được phép qua ' + result.match.name + '.' : 'Kết nối hiện tại chưa được cấp quyền.', !result.match);
      }
    } catch (error) { if (mounted.current) notify(errorText(error), true); }
    finally { if (mounted.current) setChecking(false); }
  }
  async function updateFromConnection(id: string) {
    setChecking(true);
    const path = '/admin/networks/' + id + '/current-ip';
    try {
      const { network, cidr } = await client.call<NetworkIpPreview>(path);
      if (!mounted.current) return;
      if (network.cidr === cidr) {
        notify('Mạng ' + network.name + ' đã dùng dải IP hiện tại.');
        return;
      }
      const add = needsAdditionalRange(network.cidr, cidr);
      open({
        title: add ? 'Thêm IP vào mạng' : 'Cập nhật theo IP hiện tại',
        submit: add ? 'Thêm và giữ IP cũ' : 'Cập nhật IP',
        success: 'Đã cập nhật IP cho ' + network.name + '.',
        fields: [],
        note: add ? 'Thêm một dòng riêng cho ' + network.name + '.' : 'Thay dải IP đang lưu của ' + network.name + '. Thiết bị chỉ dùng dải cũ có thể mất quyền chấm công.',
        preview: () => <div className="network-ip-preview">
          <p>Đang lưu <code>{network.cidr}</code></p>
          <p>Dải IP mới <code>{cidr}</code></p>
          {add && <Notice>Dải cũ vẫn được giữ nguyên. Chỉ thêm khi đang dùng mạng làm việc.</Notice>}
          {!network.enabled && <Notice>Mạng này đang tắt.</Notice>}
        </div>,
        run: async () => {
          await client.call(path, 'PUT', { ...(add && { add }), expectedCidr: cidr, expectedUpdatedAt: network.updatedAt });
        },
      });
    } catch (error) { if (mounted.current) notify(errorText(error), true); }
    finally { if (mounted.current) setChecking(false); }
  }
  return <>
    <PageTitle title="Mạng làm việc" subtitle="Cấu hình các kết nối Internet được phép chấm công."><button className="button primary" onClick={() => change()}><Plus size={17} /> Thêm mạng</button></PageTitle>
    <section className="card network-card"><span className="metric-icon metric-indigo"><Wifi size={21} /></span><div><h2>Kết nối hiện tại</h2>
      <p aria-live="polite">{current.ip ?? 'Không nhận được IP nguồn'} · {current.match?.name ?? 'Chưa được cấp quyền'}</p></div>
      <div className="inline-actions"><button className="button" disabled={checking} onClick={() => void test()}>{checking ? 'Đang kiểm tra…' : 'Kiểm tra kết nối'}</button>
        <button className="button" disabled={checking || !currentCidr} onClick={() => change(undefined, true)}>Đăng ký IP hiện tại</button></div>
    </section>
    {!data.networks.some(n => n.enabled) && <Notice>Chưa có mạng làm việc đang bật. Nhân viên cần ít nhất một mạng được bật để chấm công.</Notice>}
    {[...groups].map(([name, rows]) => <EditSection key={name} title={name}
      subtitle="Các dải cùng tên được nhóm để dễ quản lý. Mỗi thao tác chỉ áp dụng cho một dòng."
      action={<button className="button button-sm" onClick={() => change(undefined, false, name)}>Thêm dải IP</button>}>
      <Table mobileCards headers={['Loại', 'IP / CIDR', 'Trạng thái', 'Cập nhật', 'Thao tác']} rows={rows.map(n => ({
      key: n.id, cells: [<b>{n.cidr.includes(':') ? 'IPv6' : 'IPv4'}</b>, <div><code>{n.cidr}</code>{n.cidr.endsWith('/128') && <p>Chỉ một địa chỉ IPv6</p>}</div>, <Badge tone={n.enabled ? 'green' : 'gray'}>{n.enabled ? 'Đang bật' : 'Đã tắt'}</Badge>,
        dd(n.updatedAt), <div className="inline-actions network-row-actions">
          <button className="button button-sm" disabled={checking} aria-label={'Cập nhật theo IP hiện tại cho ' + n.name}
            onClick={() => void updateFromConnection(n.id)}>Cập nhật theo IP hiện tại</button>
          {editButton('Sửa mạng ' + n.name, () => change(n))}
          {deleteButton('Xóa mạng ' + n.name, () => remove(n))}
        </div>],
    }))} /></EditSection>)}
    <EditSection title="Lịch sử thay đổi mạng"><Table mobileCards headers={['Thời gian', 'Người thao tác', 'Thay đổi']} rows={data.networkHistory.map(a => ({
      key: a.id, cells: [dd(a.at) + ' ' + hm(a.at), actors.get(a.actor) ?? a.actor, a.detail || 'Cập nhật cấu hình'],
    }))} /></EditSection>
  </>;
}
