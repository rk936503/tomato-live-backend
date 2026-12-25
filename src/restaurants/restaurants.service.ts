import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../common/app.exception';
import type { MenuItem } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateMenuItemDto,
  MenuItemDto,
  RestaurantDto,
  UpdateMenuItemDto,
} from './restaurants.dto';

const LIST_LIMIT = 50;

@Injectable()
export class RestaurantsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<RestaurantDto[]> {
    const rows = await this.prisma.restaurant.findMany({
      include: { user: { select: { name: true } } },
      orderBy: { user: { createdAt: 'desc' } },
      take: LIST_LIMIT,
    });
    return rows.map((r) => ({ id: r.id, name: r.user.name, lat: r.lat, lng: r.lng }));
  }

  async getMenu(restaurantId: string): Promise<MenuItemDto[]> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      include: { menuItems: { orderBy: { createdAt: 'asc' } } },
    });
    if (!restaurant) throw restaurantNotFound();
    return restaurant.menuItems.map(toDto);
  }

  async addMenuItem(restaurantId: string, item: CreateMenuItemDto): Promise<MenuItemDto> {
    const restaurant = await this.prisma.restaurant.findUnique({ where: { id: restaurantId } });
    if (!restaurant) throw restaurantNotFound();
    return toDto(await this.prisma.menuItem.create({ data: { ...item, restaurantId } }));
  }

  async updateMenuItem(
    restaurantId: string,
    itemId: string,
    changes: UpdateMenuItemDto,
  ): Promise<MenuItemDto> {
    // Matching on both IDs stops a restaurant from editing another one's item.
    const [updated] = await this.prisma.menuItem.updateManyAndReturn({
      where: { id: itemId, restaurantId },
      data: changes,
    });
    if (!updated) {
      throw new AppException(HttpStatus.NOT_FOUND, 'MENU_ITEM_NOT_FOUND', 'Menu item not found');
    }
    return toDto(updated);
  }
}

export function restaurantNotFound(): AppException {
  return new AppException(HttpStatus.NOT_FOUND, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
}

function toDto({ id, name, price, available }: MenuItem): MenuItemDto {
  return { id, name, price, available };
}
