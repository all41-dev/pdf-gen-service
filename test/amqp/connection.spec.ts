import { expect } from 'chai';
import sinon from 'sinon';
import { EventEmitter } from 'node:events';
import type { ChannelModel } from 'amqplib';
import { ReconnectingConnection } from '../../src/amqp/connection';

// A stand-in for amqplib's ChannelModel: an emitter with a close()
function fakeConnection(): ChannelModel {
  return Object.assign(new EventEmitter(), {
    close: sinon.fake.resolves(undefined),
  }) as unknown as ChannelModel;
}

describe('ReconnectingConnection', () => {
  let clock: sinon.SinonFakeTimers;
  beforeEach(() => {
    clock = sinon.useFakeTimers();
  });
  afterEach(() => {
    clock.restore();
  });

  it('retries every minute until RabbitMQ is reachable, without throwing', async () => {
    const connect = sinon
      .stub()
      .onFirstCall()
      .rejects(new Error('ECONNREFUSED'))
      .onSecondCall()
      .rejects(new Error('ECONNREFUSED'))
      .onThirdCall()
      .resolves(fakeConnection());
    const setup = sinon.fake.resolves(undefined);
    const connection = new ReconnectingConnection({
      name: 'test',
      url: 'amqp://x',
      connect,
      setup,
    });

    connection.start();
    await clock.tickAsync(0);
    expect(connect.callCount).to.equal(1);

    await clock.tickAsync(59_999);
    expect(connect.callCount).to.equal(1);
    await clock.tickAsync(1);
    expect(connect.callCount).to.equal(2);

    await clock.tickAsync(60_000);
    expect(connect.callCount).to.equal(3);
    expect(setup.calledOnce).to.equal(true);
    expect(connect.firstCall.args[0]).to.equal('amqp://x');
  });

  it('treats a failing setup as a failed attempt and drops the connection', async () => {
    const model = fakeConnection();
    const connect = sinon.stub().resolves(model);
    const setup = sinon
      .stub()
      .onFirstCall()
      .rejects(new Error('PRECONDITION_FAILED'))
      .onSecondCall()
      .resolves(undefined);
    const connection = new ReconnectingConnection({
      name: 'test',
      connect,
      setup,
    });

    connection.start();
    await clock.tickAsync(0);
    expect((model.close as sinon.SinonSpy).calledOnce).to.equal(true);
    expect(connect.callCount).to.equal(1);

    await clock.tickAsync(60_000);
    expect(connect.callCount).to.equal(2);
  });

  it('calls onLost and reconnects after a connection is lost', async () => {
    const first = fakeConnection();
    const second = fakeConnection();
    const connect = sinon
      .stub()
      .onFirstCall()
      .resolves(first)
      .onSecondCall()
      .resolves(second);
    const onLost = sinon.fake();
    const connection = new ReconnectingConnection({
      name: 'test',
      connect,
      setup: sinon.fake.resolves(undefined),
      onLost,
    });

    connection.start();
    await clock.tickAsync(0);
    first.emit('error', new Error('heartbeat missed'));
    first.emit('close');

    expect(onLost.calledOnce).to.equal(true);
    expect(connect.callCount).to.equal(1);

    await clock.tickAsync(60_000);
    expect(connect.callCount).to.equal(2);
    expect(onLost.calledOnce).to.equal(true);
  });

  it('does not reconnect twice when the same connection closes twice', async () => {
    const model = fakeConnection();
    const connect = sinon.stub().resolves(model);
    const onLost = sinon.fake();
    const connection = new ReconnectingConnection({
      name: 'test',
      connect,
      setup: sinon.fake.resolves(undefined),
      onLost,
    });

    connection.start();
    await clock.tickAsync(0);
    model.emit('close');
    model.emit('close');

    expect(onLost.calledOnce).to.equal(true);
    await clock.tickAsync(60_000);
    expect(connect.callCount).to.equal(2);
  });
});
