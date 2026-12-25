import { Body, Controller, Get, HttpStatus, Patch, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.types';
import { ApiErrors } from '../common/api-errors.decorator';
import { AppException } from '../common/app.exception';
import { UuidParam } from '../common/uuid-param';
import {
  CreateMenuItemDto,
  MenuDto,
  MenuItemDto,
  RestaurantListDto,
  UpdateMenuItemDto,
} from './restaurants.dto';
import { RestaurantsService } from './restaurants.service';

@ApiTags('Restaurants')
@ApiBearerAuth()
@Controller('restaurants')
export class RestaurantsController {
  constructor(private readonly restaurants: RestaurantsService) {}

  @Get()
  @ApiOperation({ summary: 'List the 50 newest restaurants' })
  @ApiOkResponse({ type: RestaurantListDto })
  @ApiErrors(401)
  async list(): Promise<RestaurantListDto> {
    return { restaurants: await this.restaurants.list() };
  }

  @Get(':id/menu')
  @ApiOperation({ summary: "Get a restaurant's menu" })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: MenuDto })
  @ApiErrors(400, 401, 404)
  async menu(@UuidParam('id') id: string): Promise<MenuDto> {
    return { items: await this.restaurants.getMenu(id) };
  }

  @Post(':id/menu')
  @Roles('RESTAURANT', 'ADMIN')
  @ApiOperation({ summary: 'Add a menu item (own restaurant, or admin)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiCreatedResponse({ type: MenuItemDto })
  @ApiErrors(400, 401, 403, 404)
  add(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body() body: CreateMenuItemDto,
  ): Promise<MenuItemDto> {
    assertOwner(user, id);
    return this.restaurants.addMenuItem(id, body);
  }

  @Patch(':id/menu/:itemId')
  @Roles('RESTAURANT', 'ADMIN')
  @ApiOperation({ summary: 'Change a menu item. Existing orders keep their old price' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'itemId', format: 'uuid' })
  @ApiOkResponse({ type: MenuItemDto })
  @ApiErrors(400, 401, 403, 404)
  update(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @UuidParam('itemId') itemId: string,
    @Body() body: UpdateMenuItemDto,
  ): Promise<MenuItemDto> {
    assertOwner(user, id);
    return this.restaurants.updateMenuItem(id, itemId, body);
  }
}

function assertOwner(user: AuthUser, restaurantId: string): void {
  if (user.role !== 'ADMIN' && user.id !== restaurantId) {
    throw new AppException(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'This is not your restaurant');
  }
}
