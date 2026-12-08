import { Module, ValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { AuditInterceptor } from './common/audit.interceptor';
import { ListCutInterceptor } from './common/list-cut';
import { AuthGuard } from './common/auth';
import { AllExceptionsFilter } from './common/errors';
import { PrismaService } from './common/prisma.service';
import { RateLimitGuard, RateLimiter } from './common/rate-limit';
import { RedisService } from './common/redis.service';
import { CONFIG, loadConfig } from './config';
import { AuthController, AuthService, OtpService } from './modules/auth';
import { BookingController, BookingService, BookingUsersController, BookingUsersService } from './modules/booking';
import { CashController, CashService } from './modules/cash';
import { ApprovalsController, ApprovalsService } from './modules/approvals';
import { CodController, CodService, PlatformCodController } from './modules/cod';
import { PresenceController, PresenceService } from './modules/presence';
import { DispatchController, DispatchService } from './modules/dispatch';
import { StreamController, StreamService } from './modules/stream';
import { CarriersController, CarriersService } from './modules/carriers';
import { MessagingController, MessagingService } from './modules/messaging';
import { PushController, PushService } from './modules/push';
import { VoiceController, VoiceService } from './modules/voice';
import { RealtimeService } from './common/realtime.service';
import { CitiesController, CitiesService } from './modules/cities';
import { HubsController, HubsService, PlatformHubsController } from './modules/hubs';
import { RoutesController, RoutesService } from './modules/routes';
import { RoutePlannerService } from './modules/route-planner';
import { RoutePlanningController, RoutePlanningService } from './modules/route-planning';
import { EntryRulesController, EntryRulesService } from './modules/entry-rules';
import { ParcelsController, ParcelsService } from './modules/parcels';
import { FleetController, FleetService } from './modules/fleet';
import { PlatformWebhooksController, WebhooksController, WebhooksService } from './modules/webhooks';
import { EmbedController, EmbedService, EmbedSettingsController } from './modules/embed';
import { OrderUploadController, OrderUploadService } from './modules/order-upload';
import { PlatformOpenApiController } from './modules/platform-openapi';
import { PlatformSlotsController, SlotsController, SlotsService } from './modules/slots';
import { ConsentTextsController } from './modules/consent-texts';
import { DocumentsController, FilesController } from './modules/documents';
import { FaresController, FaresService } from './modules/fares';
import { EarningRulesController, FareRulesController } from './modules/rule-controllers';
import { FinanceController, FinanceService } from './modules/finance';
import { Notifier } from './modules/notify';
import { AlertsController, AlertsService, ComplianceController, ReportsController } from './modules/ops';
import { OrdersController, OrdersService } from './modules/orders';
import { PartiesController, PartiesService } from './modules/parties';
import { ApiClientsController, ApiClientsService, PlatformOrdersController, PlatformOrdersService } from './modules/platform';
import { SeedService } from './modules/seed.service';
import { SettingsService } from './modules/settings';
import { SettingsController } from './modules/settings-controller';
import { SourcingController, SourcingService } from './modules/sourcing';
import { TripSafeguardsController, TripSafeguardsService } from './modules/trip-safeguards';
import { ReceiverController, ReceiverService } from './modules/receiver';
import { DeliveryReportsController, DeliveryReportsService, PlatformReportsController } from './modules/delivery-reports';
import { BookingRulesController, BookingRulesService } from './modules/booking-rules';
import { GigController, GigService } from './modules/gig';
import { HelpdeskController, HelpdeskService } from './modules/helpdesk';
import { BookingFilesController } from './modules/documents';
import { TripsController, TripsService } from './modules/trips';
import { UsersController } from './modules/users';
import { VehicleTypesController } from './modules/vehicle-types';
import { BrandingController } from './modules/branding';
import { VehiclesController } from './modules/vehicles';
import { MapsController, MapsService } from './modules/maps';
import { DemoController, DemoService } from './modules/demo';
import { PaymentsController, PaymentsService } from './modules/payments';

@Module({
  imports: [ScheduleModule.forRoot()],
  controllers: [
    AuthController, UsersController, ApprovalsController, PartiesController, VehiclesController, FilesController, DocumentsController,
    OrdersController, SourcingController, MapsController, TripsController, FinanceController, ComplianceController, AlertsController,
    ReportsController, SettingsController, ApiClientsController, PlatformOrdersController, CitiesController, VehicleTypesController, BrandingController,
    FareRulesController, EarningRulesController, FaresController, BookingController, BookingUsersController, CashController, CodController, PlatformCodController,
    PresenceController,
    DispatchController,
    StreamController,
    CarriersController,
    DemoController,
    MessagingController,
    PushController,
    VoiceController,
    ConsentTextsController,
    TripSafeguardsController,
    ReceiverController, DeliveryReportsController, PlatformReportsController,
    BookingRulesController,
    HelpdeskController,
    GigController,
    BookingFilesController,
    PaymentsController,
    HubsController,
    PlatformHubsController,
    SlotsController,
    PlatformSlotsController,
    RoutesController,
    RoutePlanningController,
    EntryRulesController,
    ParcelsController,
    FleetController,
    WebhooksController,
    PlatformWebhooksController,
    EmbedController,
    EmbedSettingsController,
    OrderUploadController,
    PlatformOpenApiController,
  ],
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig() },
    PrismaService, RedisService, RateLimiter, Notifier, SeedService,
    SettingsService, ApprovalsService, OtpService, AuthService, PartiesService, OrdersService, SourcingService, TripsService, FinanceService, AlertsService,
    ApiClientsService, PlatformOrdersService, CitiesService, FaresService, BookingService, BookingUsersService, CashService, CodService, PresenceService, DispatchService, StreamService, RealtimeService, CarriersService, MessagingService, PushService, VoiceService, TripSafeguardsService, ReceiverService, DeliveryReportsService, BookingRulesService, HelpdeskService, GigService, PaymentsService, MapsService, DemoService, HubsService, SlotsService, RoutesService, RoutePlannerService, RoutePlanningService, EntryRulesService, ParcelsService, FleetService, WebhooksService, OrderUploadService, EmbedService,
    // Guards run in this order: throttle first so floods are cheap to reject, then authenticate.
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ListCutInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_PIPE, useValue: new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: false } }) },
  ],
})
export class AppModule {}
