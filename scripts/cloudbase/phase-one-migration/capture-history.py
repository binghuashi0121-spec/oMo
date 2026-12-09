import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory


PAGE_SIZE = 40
FIELDS = {
    'scenic_areas': '_id id scenicAreaId name shortName centerGcj02 routeGeoJson zoom status isDemo createdAt createTime',
    'vehicles': '_id id ugvID vehicleNo scenicAreaId name type model label isDemo simulation createdAt createTime',
    'trips': '_id orderNo tripNo scenicAreaId scenicAreaName vehicleId vehicleNo ugvID startAt startTime endAt endTime cancelTime cancelledAt createdAt createTime updatedAt updateTime lastUpdateAt status isDemo simulation paymentProvider paymentId runtimeId settleId transactionId depositAmountFen payerAmountFen originalAmountCents',
    'payment_orders': '_id kind tripId provider scenicAreaId vehicleId fulfillmentStatus status refundStatus refundId appId mchId currency transactionId outTradeNo amountFen payerAmountFen paidAt createdAt createTime updatedAt updateTime',
}
SCOPE = ('Projected static scenic and vehicle data, terminal trips, payment order evidence, '
         'and linked records for candidate trip and payment IDs. Login data and vehicle operations excluded.')


def now():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), sort_keys=True)


def read_page(source, collection, query):
    body = {'EnvId': source['envId'], 'MongoConnector': source['mongoConnector'],
            'MgoCommands': [{'TableName': collection, 'CommandType': 'QUERY',
                             'Command': json.dumps(query, separators=(',', ':'))}]}
    command = ['tcb', 'api', 'tcb', 'RunCommands', '-r', source['region'], '--api-version', '2018-06-08',
               '--json', '--body', encode(body)]
    for _attempt in range(2):
        try:
            result = subprocess.run(command, capture_output=True, text=True, check=True, timeout=35)
            lines = result.stdout.splitlines()
            first_json = next(i for i, line in enumerate(lines) if line.lstrip().startswith('{'))
            envelope = json.loads('\n'.join(lines[first_json:]))['data']
            response = envelope.get('Response', envelope)
            if response.get('Error') or not response.get('RequestId') or len(response['Data']) != 1:
                raise ValueError('Unexpected FlexDB result')
            raw = json.loads(response['Data'][0])
            rows = raw if isinstance(raw, list) else raw['cursor']['firstBatch']
            return envelope, [json.loads(row) if isinstance(row, str) else row for row in rows]
        except (subprocess.SubprocessError, ValueError, KeyError, StopIteration):
            continue
    raise RuntimeError(f'Read-only QUERY failed for {collection}')


def query(source, collection, condition):
    find = {'find': collection, 'filter': condition, 'sort': {'_id': 1},
            'limit': PAGE_SIZE, 'batchSize': PAGE_SIZE, 'singleBatch': True}
    if collection in FIELDS:
        find['projection'] = dict.fromkeys(FIELDS[collection].split(), 1)
    replies, rows = [], []
    while len(rows) < 10000:
        find['skip'] = len(rows)
        reply, batch = read_page(source, collection, find)
        replies.append(reply)
        rows.extend(batch)
        if len(batch) < PAGE_SIZE:
            return replies, rows
    raise RuntimeError(f'Pagination limit reached for {collection}')


def capture(source, directory):
    started_at = now()
    terminal = {'status': {'$in': ['completed', 'cancelled']}}
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {name: pool.submit(query, source, name, terminal if name == 'trips' else {}) for name in FIELDS}
        results = {name: task.result() for name, task in jobs.items()}
        trip_keys = {encode(doc['_id']) for doc in results['trips'][1]}
        payments = [payment for payment in results['payment_orders'][1]
                    if payment.get('provider') == 'wechat' and payment.get('kind') != 'payment_acceptance'
                    and encode(payment.get('tripId')) in trip_keys]
        candidate_trip_ids = list({encode(item['tripId']): item['tripId'] for item in payments}.values())
        payment_ids = {'$in': [item['_id'] for item in payments]}
        trip_refs = {'$in': candidate_trip_ids}
        linked = {'trip_runtime': {'tripId': trip_refs},
                  'trip_settlements': {'$or': [{'tripId': trip_refs}, {'orderId': trip_refs}]},
                  'payment_transactions': {'paymentId': payment_ids}, 'payment_refunds': {'paymentId': payment_ids}}
        jobs = {name: pool.submit(query, source, name, filters) for name, filters in linked.items()}
        results.update({name: task.result() for name, task in jobs.items()})

    finished_at = now()
    directory.mkdir(mode=0o700)
    for name, (replies, _rows) in results.items():
        (directory / f'{name}.pages.json').write_text(encode(replies), encoding='utf-8')
    counts = {name: len(rows) for name, (_replies, rows) in results.items()}
    manifest = {'sourceEnvId': source['envId'], 'queryScope': SCOPE, 'startedAt': started_at,
                'finishedAt': finished_at, 'collectionCounts': counts}
    (directory / 'manifest.json').write_text(encode(manifest), encoding='utf-8')
    return counts


def export(source, destination):
    os.umask(0o077)
    if not destination.is_dir() or destination.is_symlink():
        raise RuntimeError('Destination must be an existing private directory')
    with TemporaryDirectory(prefix='omo-olddb-') as work:
        staging = Path(work)
        cutoff = now()
        capture(source, staging / 'first')
        second_counts = capture(source, staging / 'second')
        archive = staging / '旧库首批归档.json'
        history = staging / '历史订单只读数据.json'
        snapshot = Path(__file__).with_name('history-snapshot.cjs')
        result = subprocess.run(['node', str(snapshot), str(staging / 'first'), str(staging / 'second'),
                                 cutoff, str(archive), '--historical-orders', str(history)],
                                capture_output=True, text=True, timeout=25)
        if result.returncode:
            raise RuntimeError(result.stderr.strip().splitlines()[0] if result.stderr.strip() else 'Snapshot validation failed')
        summary = json.loads(result.stdout)
        captured = json.loads(archive.read_text(encoding='utf-8'))
        summary.update(sourceReadCounts=second_counts, cutoffUtc=cutoff,
                       baseDemoCounts={name: sum(doc.get('isDemo') is True or doc.get('simulation') is True
                                                for doc in captured['documents'][name])
                                       for name in ('scenic_areas', 'vehicles')},
                       captureLimit='两轮同范围只读查询，并未使用单一事务快照。首批只纳入可核实真实微信资金及完整订单链的历史订单。测试基础记录保留标记。')
        summary_file = staging / '导出核对摘要.json'
        summary_file.write_text(encode(summary) + '\n', encoding='utf-8')
        for result_file in (archive, history, summary_file):
            draft = destination / f'.{result_file.name}.verified'
            with result_file.open('rb') as original, draft.open('xb') as copy:
                shutil.copyfileobj(original, copy)
            draft.replace(destination / result_file.name)
        print(encode({'folder': str(destination), 'verified': summary}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Read-only first-batch export from the old FlexDB environment')
    parser.add_argument('destination', type=Path)
    parser.add_argument('--source-database', required=True, help='Old FlexDB database name')
    args = parser.parse_args()
    config_file = Path(__file__).with_name('migration-environments.cjs')
    source = json.loads(subprocess.check_output(['node', str(config_file)], text=True, timeout=5))
    source['mongoConnector'] = {'InstanceId': 'flexdb', 'DatabaseName': args.source_database}
    export(source, args.destination)
